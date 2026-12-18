import Phaser from 'phaser';
import { estimateLaunch } from '../radar/systems/modules/launchEnvelope';
import { Antenna } from '../radar/systems/modules/antenna';
import { CfarDetector } from '../radar/systems/modules/cfarDetector';
import { playerShipSettings, world } from '../settings';
import { skirmishRocks, skirmishStarts } from '../scenes/layout';
import { MissileGuidance } from '../radar/systems/modules/missileGuidance';
import { ActiveRadarMissile } from '../entities/missiles';
import { GameTest, TestContext } from './testHarness';
import {
    MISSILE_RADAR_MAX_MISSED_LOCK_FRAMES, decoySettings, JAMMER_DURATION_MS, JAMMER_MASKING_FACTOR, RADAR_DEFAULT_RANGE_PX, SIM_STEP_MS, STT_ACQUISITION_FRAMES,
} from '../radar/data/radarGameSettings';
import { MissileRadar } from '../radar/systems/modules/missileRadar';
import { Ray } from '../physics/ray';
import { chaffTransmission, gasTransmission } from '../radar/data/signalPath';
import type { GasVolume } from '../radar/data/types';
import { RWR_SEEKER_KEY_PREFIX } from '../radar/systems/modules/rwr';
import { Target } from '../entities/ship';
import type { TrackingComputer } from '../radar/systems/modules/trackingComputer';

// In-game tests for the player radar's signal path: how far the emission
// carries, who gets warned by it, what comes back as a track, and what the
// medium and a jammer do to both.
//
// Every test states its geometry as a range from the player, expressed as a
// fraction of the radar's rated range, because that ratio is what the energy
// budget (and therefore every expectation here) is written in terms of. The
// rated range — the 700 px the interface draws — is where a *reference* hull's
// echo drops to the receiver's noise floor. It is a property of the return, not
// a wall the pulse stops at, so several of these tests are about what happens
// on the far side of it.

// A 60-degree RWS cone stepped 1 degree per frame: one sweep leg per 60 frames.
const FRAMES_PER_SWEEP = 60;

// Ranges as a multiple of the radar's rated range (RADAR_DEFAULT_RANGE_PX).
// Past the rated range a reference hull has no chance of a return, but the
// emission is still out there: an RWR only has to hear the pulse, not send an
// echo back. Comfortably past 1.0x rather than just past it: detectionProbability
// never reaches exactly zero (its floor is RADAR_PFA, however faint the
// signal), so a range right on the knee is tested — once per sweep leg, over
// several legs — often enough that an occasional floor-crossing is expected
// rather than a sign the physics broke. Shared with the boosted-cross-section
// broadside case below, which needs the opposite margin (reliably detected,
// not reliably missed), so it cannot be pushed arbitrarily far out — a test
// with no such counterpart (RWR_ONLY_OUTSIDE_RANGE) can afford to.
const OUTSIDE_RADAR_RANGE = 1.3;
// A range with no "must still be detected" case sharing it, so it can sit far
// enough past the knee that the floor's residual chance is comfortably small
// over several sweep legs — while staying well under the one-way horizon
// (~1.69x, where emissionSignal itself reaches the noise floor: see
// RWR_HORIZON_FACTOR in data/signalPath.ts), so the RWR side of the same test
// stays a near-certainty rather than trading one flaky assertion for another.
const RWR_ONLY_OUTSIDE_RANGE = 1.6;
const RWR_WATCH_LEGS = 30;
// Close enough that the hull spans several of the sweep's rays.
const RWR_CLOSE_RANGE_FACTOR = 0.5;
// Far enough out that even one-way there is nothing left to receive.
const BEYOND_RWR_RANGE = 2.0;
// Inside the rated range, but far enough out that a cloud in the way costs more
// signal than the budget has to spare.
const GAS_FAR_RANGE_FACTOR = 0.71;
// Deep inside it, where there is signal to burn — the same cloud costs the same
// fraction of it and the contact is still there.
const GAS_NEAR_RANGE_FACTOR = 0.29;
// The test's cloud is thinner than a default one, on purpose. A default cloud
// (gasCloudSettings.DENSITY, 0.8) pulls a 700 px radar in to ~290 px through
// its core, and the band here spans 10-290 px: the near drone (203 px) would
// sit close enough to that edge to make "seen through the cloud" a dice roll.
// At 0.4 the near contact has signal to spare, while the far one (497 px) is
// left under the noise floor.
const GAS_TEST_DENSITY = 0.4;

// Where jamming wins and where it loses. A jamming burst is quoted against a
// reference echo at the rated range (JAMMER_POWER in radarGameSettings); the
// echo grows as the fourth power of closing range while the burst only
// strengthens as the square, so at 0.8x the burst comfortably wins the J/S
// contest and its echo is displaced, while at 0.45x the same hull's echo
// burns through. The two jamming tests below sit one on each side.
const JAMMER_RANGE_FACTOR = 0.8;
const BURNTHROUGH_RANGE_FACTOR = 0.45;

// A jammed echo is displaced by at least JAMMER_DISTANCE_ERROR_MIN_PX (60) in
// range, so anything nearer than this to the real hull is a genuine return, not
// the spoof.
const FAKE_TRACK_MIN_OFFSET_PX = 50;

// A track this close to a hull is that hull's: well inside the tracking
// computer's own cluster radius, and far nearer than any other contact a test
// places.
const TRACK_ON_TARGET_PX = 120;

// Closest approach of any of the player's tracks to where the drone really is.
// Infinity when the radar holds no track at all.
function nearestTrackOffset(ctx: TestContext, drone: Target): number {
    return ctx.player.radar.getTracks().reduce(
        (best, track) => Math.min(best, Phaser.Math.Distance.Between(track.pos.x, track.pos.y, drone.x, drone.y)),
        Infinity,
    );
}

// Sample the player's track picture once per frame for `frames` frames.
// `trackFraction` is how much of that time it held *any* track at all — a
// coarse measure that also counts a stray thermal false alarm having nothing
// to do with `drone` (see RADAR_FALSE_ALARM_RATE), so it is reported for
// context rather than asserted on directly. `everOnDrone` is the real claim a
// "no track formed on this drone" test wants: whether a track ever actually
// sat close enough to be it, which a false alarm elsewhere does not affect.
async function measureTrackPresence(
    ctx: TestContext,
    drone: Target,
    frames: number,
): Promise<{ trackFraction: number; everOnDrone: boolean }> {
    let framesWithTrack = 0;
    let everOnDrone = false;
    for (let i = 0; i < frames; i++) {
        await ctx.frames(1);
        if (ctx.player.radar.getTracks().length > 0) framesWithTrack++;
        if (nearestTrackOffset(ctx, drone) < TRACK_ON_TARGET_PX) everOnDrone = true;
    }
    return { trackFraction: framesWithTrack / frames, everOnDrone };
}

// Watch for `sweeps` sweep legs and count, for each hull, the legs that brought
// at least one return from within `withinPx` of it: what the receiver handed
// the tracker. Counting frames with a track on the hull would count one lucky
// echo several times over, since the tracker coasts on it.
async function echoSweeps(ctx: TestContext, hulls: Target[], sweeps: number, withinPx: number): Promise<number[]> {
    const tracker = (ctx.player.radar as unknown as { trackingComputer: TrackingComputer }).trackingComputer;
    const update = tracker.update.bind(tracker);
    const heard = hulls.map(() => 0);
    tracker.update = (...args: Parameters<TrackingComputer['update']>) => {
        hulls.forEach((hull, n) => {
            if (args[0].some(r => Phaser.Math.Distance.Between(r.point.x, r.point.y, hull.x, hull.y) < withinPx)) heard[n]++;
        });
        return update(...args);
    };
    await ctx.frames(FRAMES_PER_SWEEP * sweeps);
    tracker.update = update;
    return heard;
}

// (a) One-way beats two-way: an emission only has to reach the target, while a
// return has to survive the trip out *and* back. So the range at which a ship
// can be warned that it is being swept is longer than the range at which the
// sweeping radar can see it — being outside a radar's rated range is no
// protection from knowing it is looking.
const rwrWarnsOutsideRadarRange: GameTest = {
    name: "RWR warns outside the radar's own range",
    description: `A drone at ${RWR_ONLY_OUTSIDE_RANGE}x the player's radar range is too far out for the player `
        + 'to form any track on it, but its RWR still hears the sweep.',
    async run(ctx) {
        const rangePx = RADAR_DEFAULT_RANGE_PX * RWR_ONLY_OUTSIDE_RANGE;
        const drone = ctx.scene.spawnDrone({
            bearingDeg: ctx.player.getDirection(),
            rangePx,
        });

        // "No track on it" is a claim about the drone's echo, not about noise.
        ctx.scene.muteFalseAlarms();

        let everWarned = false;
        const stopWatching = watchRwr(ctx, drone, () => { everWarned = true; });
        // Out here a lone echo is rare but never impossible, and leaves a
        // tentative track behind: the claim is that none is ever confirmed.
        let everConfirmed = false;
        const watchTracks = (): void => {
            if (ctx.player.radar.getTracks().some(t => t.confidence >= 0.5
                && Phaser.Math.Distance.Between(t.pos.x, t.pos.y, drone.x, drone.y) < TRACK_ON_TARGET_PX)) everConfirmed = true;
        };
        ctx.scene.events.on(Phaser.Scenes.Events.POST_UPDATE, watchTracks);
        const { trackFraction } = await measureTrackPresence(ctx, drone, FRAMES_PER_SWEEP * 6);
        ctx.scene.events.off(Phaser.Scenes.Events.POST_UPDATE, watchTracks);
        // The warning is watched for much longer than the track: it must come,
        // while a track that never forms is only a fair claim over a short
        // watch (the detection curve never quite reaches zero).
        await ctx.frames(FRAMES_PER_SWEEP * (RWR_WATCH_LEGS - 6));
        stopWatching();

        ctx.check('player forms no confirmed track on it', !everConfirmed,
            `any-track held for ${(trackFraction * 100).toFixed(0)}% of the run`);
        ctx.check('drone RWR still hears the sweep', everWarned,
            `range ${Math.round(rangePx)}px, radar range ${RADAR_DEFAULT_RANGE_PX}px`);
    },
};

// The warning receiver is one antenna: a beam passing over it is one intercept,
// however many of the sweep's rays also strike the hull around it.
const rwrOneInterceptPerPassage: GameTest = {
    name: 'RWR intercepts a sweeping beam once per passage',
    description: 'A drone close ahead, wide enough to catch several rays per leg, records one emission per '
        + 'sweep leg on its RWR, not one per ray.',
    async run(ctx) {
        const drone = ctx.scene.spawnDrone({
            bearingDeg: ctx.player.getDirection(),
            rangePx: RADAR_DEFAULT_RANGE_PX * RWR_CLOSE_RANGE_FACTOR,
        });
        const rwr = drone.radar.rwrReceiver;
        const receive = rwr.receive.bind(rwr);
        let intercepts = 0;
        rwr.receive = (...args) => { intercepts++; receive(...args); };
        await ctx.frames(FRAMES_PER_SWEEP * RWR_WATCH_LEGS);
        rwr.receive = receive;

        ctx.check('about one intercept per leg',
            intercepts >= RWR_WATCH_LEGS * 0.75 && intercepts <= RWR_WATCH_LEGS + 1,
            `${intercepts} in ${RWR_WATCH_LEGS} legs`);
    },
};

// (b) The other end of the same rule: past the beam's reach there is no energy
// left to receive, so a ship out there is not warned at all — it never learns
// the player is there.
const rwrSilentFarOut: GameTest = {
    name: 'RWR stays silent far outside the sweep',
    description: `A drone at ${BEYOND_RWR_RANGE}x radar range receives too little energy to notice: `
        + 'no RWR contact, and no track for the player either.',
    async run(ctx) {
        const rangePx = RADAR_DEFAULT_RANGE_PX * BEYOND_RWR_RANGE;
        const drone = ctx.scene.spawnDrone({
            bearingDeg: ctx.player.getDirection(),
            rangePx,
        });

        let everWarned = false;
        const stopWatching = watchRwr(ctx, drone, () => { everWarned = true; });
        const { trackFraction, everOnDrone } = await measureTrackPresence(ctx, drone, FRAMES_PER_SWEEP * 4);
        stopWatching();

        ctx.check('drone RWR stays silent', !everWarned,
            `range ${Math.round(rangePx)}px, radar range ${RADAR_DEFAULT_RANGE_PX}px`);
        ctx.check('player forms no track', !everOnDrone,
            `any-track held for ${(trackFraction * 100).toFixed(0)}% of the run`);
    },
};

// (c) The return leg is decided by energy, and how much energy comes back
// depends on how much hull was pointed at the beam. Two identical cargo
// haulers at the same range, one bow-on and one broadside: the broadside one
// throws back over twice the signal and is tracked from beyond the range ring,
// where the bow-on one is not detectable at all. This is the mechanic behind
// beaming a search radar — and the reason the ring is a display, not a limit.
// Closer in than OUTSIDE_RADAR_RANGE: at 1.3x the broadside hull itself only
// answered on 0-9 sweeps of 40, too few to tell from the bow-on one.
const ASPECT_RANGE_FACTOR = 1.15;
const ASPECT_SWEEPS = 80;
const ASPECT_BROADSIDE_MIN = 8;

const crossSectionDecidesRange: GameTest = {
    name: 'Aspect decides how far a hull is seen',
    description: `Two cargo hulls at 1.15x radar range, one broadside and one bow-on. `
        + 'The broadside hull returns enough energy to be detected past the range ring; the bow-on one far less often.',
    async run(ctx) {
        const rangePx = RADAR_DEFAULT_RANGE_PX * ASPECT_RANGE_FACTOR;
        const boresight = ctx.player.getDirection();
        // Off boresight to either side, so both sit inside the 60-degree cone
        // at the same range and neither can shadow the other.
        const broadside = ctx.scene.spawnDrone({
            bearingDeg: boresight - 20,
            rangePx,
            facingDeg: boresight - 20 + 90,
            hull: 'cargo',
        });
        const bowOn = ctx.scene.spawnDrone({
            bearingDeg: boresight + 20,
            rangePx,
            facingDeg: boresight + 20 + 180,
            hull: 'cargo',
        });

        // Past the ring even the broadside echo is a faint one, so the claim is
        // about how often each hull answers over a long watch, not about any
        // one sweep: the detection curve never quite reaches zero for either.
        ctx.scene.muteFalseAlarms();
        const [side, bow] = await echoSweeps(ctx, [broadside, bowOn], ASPECT_SWEEPS, TRACK_ON_TARGET_PX);

        ctx.check('the broadside hull is detected past the range ring', side >= ASPECT_BROADSIDE_MIN,
            `echoed on ${side} of ${ASPECT_SWEEPS} sweeps, range ${Math.round(rangePx)}px`);
        ctx.check('the bow-on hull is detected far less often', bow * 2 < side,
            `echoed on ${bow} of ${ASPECT_SWEEPS} sweeps against ${side} broadside`);
    },
};

// (d) The range ring is where the interface stops, and fire control stops with
// it. The radar can hold a contact beyond it — test (c) is exactly that — but a
// track the scope is not drawing is not a firing solution: the trigger does
// nothing. The rule binds the AI too, since it drives the same radar.
const noShotAtAnUndisplayedTrack: GameTest = {
    name: 'Fire control will not shoot at what the scope does not show',
    description: `A broadside cargo hull at ${OUTSIDE_RADAR_RANGE}x radar range is tracked, but sits `
        + 'outside the range the interface draws, so the VIM-220 stays on the rail.',
    async run(ctx) {
        const radar = ctx.player.radar;
        const drone = ctx.scene.spawnDrone({
            bearingDeg: ctx.player.getDirection(),
            rangePx: RADAR_DEFAULT_RANGE_PX * OUTSIDE_RADAR_RANGE,
            facingDeg: ctx.player.getDirection() + 90,
            hull: 'cargo',
        });

        // TWS is the VIM-220's mode, and the shot needs a maintained track. A
        // noise track inside the ring would be a legitimate thing to shoot at,
        // so there are none: the only track is the one beyond it.
        ctx.scene.muteFalseAlarms();
        radar.enterTws();
        const tracked = await ctx.waitUntil(
            () => nearestTrackOffset(ctx, drone) < TRACK_ON_TARGET_PX,
            FRAMES_PER_SWEEP * 40,
        );
        ctx.check('the radar holds a track on it', tracked,
            `nearest track ${formatOffset(nearestTrackOffset(ctx, drone))} from the hull`);

        radar.selectWeapon('VIM-220');
        const loadBefore = radar.getWeaponLoad('VIM-220');
        radar.shoot();

        ctx.check('the trigger does nothing', radar.getWeaponLoad('VIM-220') === loadBefore,
            `load ${loadBefore} -> ${radar.getWeaponLoad('VIM-220')}`);
    },
};

// (e) Gas is an absorbing medium, not a wall. It taxes the energy in the beam
// (twice over, since the echo comes back through it), so what it really costs
// the radar is range: the same cloud that loses a contact well out is no
// obstacle at all to one close in, which still has signal to spare.
const GAS_SWEEPS = 30;

const gasCostsRangeNotSight: GameTest = {
    name: 'Gas costs the radar range, not sight',
    description: 'One band of gas across the nose, with a drone behind it at each of two ranges. '
        + 'The far one is absorbed away; the near one is tracked straight through the same cloud.',
    async run(ctx) {
        const boresight = ctx.player.getDirection();
        // A band lying across the boresight, close in, so both drones are
        // looked at through it.
        ctx.scene.spawnGasCloud({
            bearingDeg: boresight,
            rangePx: 150,
            alongDeg: boresight + 90,
            lengthPx: 400,
            density: GAS_TEST_DENSITY,
        });

        const far = ctx.scene.spawnDrone({
            bearingDeg: boresight - 20,
            rangePx: RADAR_DEFAULT_RANGE_PX * GAS_FAR_RANGE_FACTOR,
        });
        const near = ctx.scene.spawnDrone({
            bearingDeg: boresight + 20,
            rangePx: RADAR_DEFAULT_RANGE_PX * GAS_NEAR_RANGE_FACTOR,
        });

        // Long enough that how often each answers is a property of the cloud
        // and not of the dice.
        ctx.scene.muteFalseAlarms();
        const [farSweeps, nearSweeps] = await echoSweeps(ctx, [far, near], GAS_SWEEPS, TRACK_ON_TARGET_PX);

        ctx.check('the far contact is lost in the cloud', farSweeps <= GAS_SWEEPS * 0.2,
            `echoed on ${farSweeps} of ${GAS_SWEEPS} sweeps`);
        ctx.check('the near contact is seen through the same cloud', nearSweeps >= GAS_SWEEPS * 0.5,
            `echoed on ${nearSweeps} of ${GAS_SWEEPS} sweeps`);
    },
};

// What a hit carries into the energy budget is what ONE crossing of the medium
// lets through: returnSignal squares it for the way back. Read off the hits
// themselves, because a loss paid twice over still looks like "gas costs
// range" in any test that only counts echoes.
const mediumIsPaidOnceEachWay: GameTest = {
    name: 'Gas and chaff are paid once out and once back',
    description: 'One drone behind a patch of gas, another behind its own chaff. Each ship hit carries '
        + 'the one-way transmission of what lies in front of it, not the round trip.',
    async run(ctx) {
        const boresight = ctx.player.getDirection();
        const rangePx = 320;
        ctx.scene.spawnGasCloud({
            bearingDeg: boresight - 20,
            rangePx: 150,
            alongDeg: boresight - 20 + 90,
            lengthPx: 60,
            radius: 50,
        });
        const gassed = ctx.scene.spawnDrone({ bearingDeg: boresight - 20, rangePx });
        // Nose away from the player, so the chaff leaves on the near side.
        const screened = ctx.scene.spawnDrone({
            bearingDeg: boresight + 20, rangePx, facingDeg: boresight + 20,
        });
        screened.deployDecoy();

        type Reflectors = {
            reflectorsAlong(...args: unknown[]): { ship: { point: Phaser.Math.Vector2; transmission: number } | null };
        };
        const radar = ctx.player.radar as unknown as Reflectors;
        const along = radar.reflectorsAlong.bind(ctx.player.radar);
        const gassedHits: { carried: number; oneWay: number }[] = [];
        const screenedHits: number[] = [];
        radar.reflectorsAlong = (...args) => {
            const lit = along(...args);
            const hit = lit.ship;
            if (hit) {
                const from = args[1] as { x: number; y: number };
                const near = (hull: Target): boolean =>
                    Phaser.Math.Distance.Between(hit.point.x, hit.point.y, hull.x, hull.y) < TRACK_ON_TARGET_PX;
                if (near(gassed)) {
                    gassedHits.push({
                        carried: hit.transmission,
                        oneWay: gasTransmission(from, hit.point, args[7] as GasVolume[]),
                    });
                }
                if (near(screened)) screenedHits.push(hit.transmission);
            }
            return lit;
        };
        await ctx.frames(FRAMES_PER_SWEEP * 2);

        const off = gassedHits.filter(h => h.oneWay > 0.9 || Math.abs(h.carried - h.oneWay) > 1e-6);
        ctx.check('a hit behind gas carries the one-way transmission', gassedHits.length > 0 && off.length === 0,
            `${off.length} of ${gassedHits.length} hits off, e.g. carried `
            + `${gassedHits[0]?.carried.toFixed(3)} for one-way ${gassedHits[0]?.oneWay.toFixed(3)}`);
        const oneWayChaff = decoySettings.ONE_WAY_TRANSMISSION;
        const lowest = Math.min(...screenedHits);
        ctx.check('a hit behind chaff carries the one-way transmission',
            screenedHits.length > 0 && Math.abs(lowest - oneWayChaff) < 1e-6,
            `lowest carried ${lowest.toFixed(3)} over ${screenedHits.length} hits, one-way ${oneWayChaff}`);
    },
};

const isolatedJammer: GameTest = {
    name: 'Jamming leaves a separate bearing intact',
    description: 'A burst displaces its own echo while a second drone stays on the correct bearing.',
    async run(ctx) {
        const nose = ctx.player.getDirection();
        const jammer = ctx.scene.spawnDrone({ bearingDeg: nose - 18, rangePx: 560, emitting: true });
        // A strong echo also checks the converse: it must not burn through
        // the jammer on the other bearing for the entire sweep.
        const clear = ctx.scene.spawnDrone({ bearingDeg: nose + 18, rangePx: 280, facingDeg: nose + 108 });
        ctx.scene.muteFalseAlarms();
        jammer.radar.activateJammer();
        const [real, displaced] = await echoSweeps(ctx, [clear, jammer], 5, FAKE_TRACK_MIN_OFFSET_PX);
        ctx.check('unrelated echo stays on its hull', real >= 3, `${real} sweeps`);
        ctx.check('no honest echo at the jammer', displaced === 0, `${displaced} sweeps`);
        ctx.check('a displaced track survives away from the clear hull', ctx.player.radar.getTracks().some(
            track => Phaser.Math.Distance.BetweenPoints(track.pos, clear) > 100,
        ));
    },
};

const shadowedJammer: GameTest = {
    name: 'Terrain shadows a jammer strobe',
    description: 'An active jammer behind a solid rock cannot paint the receiver.',
    async run(ctx) {
        const bearingDeg = ctx.player.getDirection();
        const jammer = ctx.scene.spawnDrone({ bearingDeg, rangePx: 560, emitting: true });
        ctx.scene.spawnAsteroid({ bearingDeg, rangePx: 300, radiusPx: 75 });
        jammer.radar.activateJammer();
        await ctx.frames(FRAMES_PER_SWEEP);
        ctx.check('burst is active', jammer.radar.jammer.isActive());
        ctx.check('no jammer strobe', !ctx.player.radar.rwrReceiver.getRwrSignals().some(s => s.isJammer));
    },
};

const staggeredLaunches: GameTest = {
    name: 'Staggered launches have independent flight limits',
    description: 'Two rounds launched half a second apart expire at their own flight limits.',
    async run(ctx) {
        const guidance = new MissileGuidance();
        const launch = () => ctx.scene.add.sarhMissile({ x: 300, y: 300, dirX: 1, dirY: 0 });
        const first = launch();
        let rounds = [first];
        const advance = (ticks: number) => {
            for (let i = 0; i < ticks; i++) {
                guidance.update(rounds, SIM_STEP_MS, {
                    sttTrack: null, tracks: [], remoteTracks: [], targets: [], irSources: [],
                    decoyCircles: [], gasVolumes: [], terrain: [], datalink: null, now: ctx.scene.time.now,
                });
            }
        };
        advance(30);
        const second = launch();
        rounds = [first, second];
        advance(Math.round(first.lifetime * 1000 / SIM_STEP_MS) - 31);
        ctx.check('both missiles coast through the penultimate tick', first.active && second.active);
        advance(1);
        ctx.check('only the first expires', !first.active && second.active);
        advance(29);
        ctx.check('second still has its last tick', second.active);
        advance(1);
        ctx.check('second expires exactly 30 ticks later', !second.active);
    },
};

const detachedMissiles: GameTest = {
    name: 'Missile clocks survive launcher destruction',
    description: 'Rounds with different remaining lifetimes keep separate ages and the autonomous seeker still sees the player.',
    async run(ctx) {
        const owner = ctx.scene.spawnDrone({ bearingDeg: -90, rangePx: 400 });
        const launch = () => ctx.scene.add.activeRadarMissile({
            owner, x: ctx.player.x, y: ctx.player.y - 180, dirX: 0, dirY: 1,
        });
        const first = launch();
        const second = launch();
        owner.destroy();
        first.missileRadar.activate();
        first.missileAge = first.lifetime - 0.5;
        await ctx.frames(2);
        ctx.check('seeker acquires after launcher loss', first.missileRadar.getLockedTargetId() === ctx.player.id);
        ctx.check('separate flight times', Math.abs(first.missileAge - second.missileAge - (first.lifetime - 0.5)) < 1e-6);
        await ctx.waitUntil(() => !first.active, 180);
        ctx.check('first round expired at its flight limit', !first.active && first.missileAge === first.lifetime);
        ctx.check('second round still flies', second.active && second.missileAge >= 0.5 - 1e-9);
    },
};

// A jammer displaces the echoes on the pulses that paint it.
const jammingShipShowsAsFalseTrack: GameTest = {
    name: 'Jamming ship shows as a displaced false track',
    description: 'A drone with its jammer running and its cone on the player is tracked, '
        + 'but the track it produces is offset from where the ship really is.',
    async run(ctx) {
        const drone = ctx.scene.spawnDrone({
            bearingDeg: ctx.player.getDirection(),
            rangePx: RADAR_DEFAULT_RANGE_PX * JAMMER_RANGE_FACTOR,
            emitting: true,
        });
        // Burst before the first sweep completes, so no honest track is ever
        // built to compare against.
        drone.radar.activateJammer();

        const tracked = await ctx.waitUntil(
            () => ctx.player.radar.getTracks().length > 0,
            FRAMES_PER_SWEEP * 6,
        );
        const offset = nearestTrackOffset(ctx, drone);

        ctx.check('jammer is transmitting', drone.radar.jammer.isActive());
        ctx.check('player forms a track', tracked,
            `${ctx.player.radar.getTracks().length} track(s)`);
        ctx.check('no track sits on the real hull', offset >= FAKE_TRACK_MIN_OFFSET_PX,
            `nearest track ${formatOffset(offset)} from the ship (min ${FAKE_TRACK_MIN_OFFSET_PX}px)`);
    },
};

// (f2) The other side of the energy contest: the echo grows as the fourth
// power of closing range while the jammer's burst only strengthens as the
// square, so the same hull that is rewritten out at 0.8x burns through close
// in — and a broadside cargo hauler, more than twice the reflector, burns
// through sooner still. Close enough, the jammer is just a loud neighbour:
// the real contact tracks through it, on the hull, unmoved.
const jammingBurnsThroughCloseIn: GameTest = {
    name: 'Burn-through: a close echo out-shouts the jammer',
    description: `A broadside cargo hull at ${BURNTHROUGH_RANGE_FACTOR}x radar range with its jammer `
        + 'running is tracked on the hull anyway — the burst loses the J/S contest.',
    async run(ctx) {
        const drone = ctx.scene.spawnDrone({
            bearingDeg: ctx.player.getDirection(),
            rangePx: RADAR_DEFAULT_RANGE_PX * BURNTHROUGH_RANGE_FACTOR,
            facingDeg: ctx.player.getDirection() + 90,
            hull: 'cargo',
            emitting: true,
        });
        drone.radar.activateJammer();

        const tracked = await ctx.waitUntil(
            () => ctx.player.radar.getTracks().length > 0,
            FRAMES_PER_SWEEP * 6,
        );
        const offset = nearestTrackOffset(ctx, drone);

        ctx.check('jammer is transmitting', drone.radar.jammer.isActive());
        ctx.check('player forms a track', tracked,
            `${ctx.player.radar.getTracks().length} track(s)`);
        ctx.check('the track sits on the hull', offset < FAKE_TRACK_MIN_OFFSET_PX,
            `nearest track ${formatOffset(offset)} from the ship (max ${FAKE_TRACK_MIN_OFFSET_PX}px)`);
    },
};

// (f2b) The same contest against a lock. A staring beam cannot be spoofed, so
// the burst is noise in it: the beam's gain counts once for the burst and twice
// for the echo. Far out the noise starves the lock until it breaks; close in
// the echo burns through. The far range has its own clean-lock control, so a
// lock too weak to hold by itself would show.
const LOCK_JAM_FAR_FACTOR = 0.85;
const LOCK_JAM_CLOSE_FACTOR = 0.3;

// Lock a nose-on drone, then run its jammer (or not) for a whole burst. Reports
// how many frames the lock lasted from the start of the burst, and the J/S of
// the dwells that were contested.
async function lockThroughBurst(ctx: TestContext, rangeFactor: number, jam: boolean): Promise<{
    locked: boolean; heldFrames: number; burstFrames: number; jamToSignal: number; contested: number;
}> {
    const radar = ctx.player.radar;
    const drone = ctx.scene.spawnDrone({
        bearingDeg: ctx.player.getDirection(),
        rangePx: RADAR_DEFAULT_RANGE_PX * rangeFactor,
        emitting: true,
    });
    radar.enterRws();
    for (let tries = 0; tries < 6 && radar.getMode() !== 'stt'; tries++) {
        await ctx.waitUntil(() => nearestTrackOffset(ctx, drone) < FAKE_TRACK_MIN_OFFSET_PX, FRAMES_PER_SWEEP * 12);
        radar.enterStt();
        // Past the acquisition beam, so the contest is the settled lock's.
        await ctx.frames(STT_ACQUISITION_FRAMES + 10);
    }
    const locked = radar.getMode() === 'stt';

    const video = (radar as unknown as { receiverVideoRenderer: { update(...args: unknown[]): void } }).receiverVideoRenderer;
    const update = video.update.bind(video);
    const ratios: number[] = [];
    video.update = (...args: unknown[]): void => {
        const contest = args[1] as { jammerSignal: number; echoSignal: number } | null;
        if (contest && contest.echoSignal > 0 && radar.getMode() === 'stt') ratios.push(contest.jammerSignal / contest.echoSignal);
        update(...args);
    };
    if (jam) drone.radar.activateJammer();
    const burstFrames = Math.round(JAMMER_DURATION_MS / SIM_STEP_MS);
    let heldFrames = 0;
    while (locked && heldFrames < burstFrames && radar.getMode() === 'stt') {
        await ctx.frames(1);
        heldFrames++;
    }
    video.update = update;
    return {
        locked, heldFrames, burstFrames, contested: ratios.length,
        jamToSignal: ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : 0,
    };
}

const jammingBreaksFarLock: GameTest = {
    name: 'Jamming breaks a lock held far out',
    description: `A nose-on drone locked at ${LOCK_JAM_FAR_FACTOR}x radar range turns its jammer on the radar: the burst `
        + 'drowns the echo and the lock breaks before the burst is over.',
    async run(ctx) {
        const r = await lockThroughBurst(ctx, LOCK_JAM_FAR_FACTOR, true);
        ctx.check('the player locked the drone', r.locked);
        ctx.check('the burst masks the lock\'s echo', r.jamToSignal * JAMMER_MASKING_FACTOR > 1, `J/S ${r.jamToSignal.toFixed(2)} over ${r.contested} dwells`);
        ctx.check('the lock breaks within the burst', r.locked && r.heldFrames < r.burstFrames, `held ${r.heldFrames} of ${r.burstFrames} frames`);
    },
};

const farLockHoldsUnjammed: GameTest = {
    name: 'The same far lock holds with no jammer running',
    description: 'The control: same drone, same range, no burst. Nothing is contested and the lock lasts as long as the burst would.',
    async run(ctx) {
        const r = await lockThroughBurst(ctx, LOCK_JAM_FAR_FACTOR, false);
        ctx.check('the player locked the drone', r.locked);
        ctx.check('no dwell is contested', r.contested === 0, `${r.contested} contested`);
        ctx.check('the lock holds', r.locked && r.heldFrames === r.burstFrames, `held ${r.heldFrames} of ${r.burstFrames} frames`);
    },
};

const closeLockBurnsThrough: GameTest = {
    name: 'Burn-through: a close lock rides out the burst',
    description: `The same drone at ${LOCK_JAM_CLOSE_FACTOR}x radar range jams for a whole burst and the lock holds.`,
    async run(ctx) {
        const r = await lockThroughBurst(ctx, LOCK_JAM_CLOSE_FACTOR, true);
        ctx.check('the player locked the drone', r.locked);
        ctx.check('the burst is in the lock, and loses to its echo', r.contested > 0 && r.jamToSignal * JAMMER_MASKING_FACTOR < 1,
            `J/S ${r.jamToSignal.toFixed(2)} over ${r.contested} dwells`);
        ctx.check('the lock holds through the burst', r.locked && r.heldFrames === r.burstFrames, `held ${r.heldFrames} of ${r.burstFrames} frames`);
    },
};

// (f3) The jammer is an emission too, and a loud one: whoever it is pointed
// at hears it regardless of the energy contest — a burst that cannot fool the
// radar is still being heard by it. The victim's RWR marks the jammer as a
// strobe at its bearing while the burst runs.
const jammerShowsAsStrobe: GameTest = {
    name: 'A jamming burst strobes on the victim RWR',
    description: 'A drone running its jammer with its cone on the player shows up on the '
        + "player's RWR as a jammer strobe at the jammer's bearing.",
    async run(ctx) {
        const boresight = ctx.player.getDirection();
        const drone = ctx.scene.spawnDrone({
            bearingDeg: boresight,
            rangePx: RADAR_DEFAULT_RANGE_PX * BURNTHROUGH_RANGE_FACTOR,
            emitting: true,
        });
        drone.radar.activateJammer();

        let strobed = false;
        for (let i = 0; i < FRAMES_PER_SWEEP * 4 && !strobed; i++) {
            await ctx.frames(1);
            strobed = ctx.player.radar.rwrReceiver.getRwrSignals().some(s => s.isJammer);
        }
        ctx.check('jammer is transmitting', drone.radar.jammer.isActive());
        ctx.check('the RWR shows the jammer strobe', strobed,
            `signals: ${ctx.player.radar.rwrReceiver.getRwrSignals()
                .map(s => s.isJammer ? 'strobe' : s.isLocked ? 'lock' : 'search').join(', ') || 'none'}`);
    },
};

// (i) MTI: clutter is the one thing with no radial rate. The same hull parked
// beside a rock sits in the notch — measured but not believed, so it never
// holds a confirmed track — while the identical hull under way carries the
// radial rate the clutter lacks and lifts out of the same rock's masking.
// The contact that never moves still flickers transiently (a fresh contact
// has no measured motion yet, so it is gated until proven) — what it never
// earns is confirmation.
const mtiMasksStationaryContact: GameTest = {
    name: 'MTI: a parked contact in clutter is rejected, a moving one is not',
    description: 'Two cargo hulls beside one rock: the parked one never holds a confirmed '
        + 'track in the clutter; the same hull moving radially is tracked normally.',
    async run(ctx) {
        const boresight = ctx.player.getDirection();
        // One rock per hull, on opposite sides of boresight: each hull close
        // enough to its rock to sit in its clutter window (the CFAR reference
        // reaches ~2 cells = 100px) but clear of its hull, and the two hulls
        // far enough apart (well over the 200px tracking gate) that neither
        // can be mistaken for the other. Any further out and the density the
        // gate is judged against dilutes to nothing — which is the honest
        // answer: clutter that is not around the contact does not notch it.
        // The rocks stay small so a ~65px cargo hull clears them with room to
        // fly past rather than crash into them.
        ctx.scene.spawnAsteroid({ bearingDeg: boresight - 15, rangePx: 460, radiusPx: 70 });
        const parked = ctx.scene.spawnDrone({
            bearingDeg: boresight - 25,
            rangePx: 340,
            hull: 'cargo',
        });
        ctx.scene.spawnAsteroid({ bearingDeg: boresight + 15, rangePx: 460, radiusPx: 70 });
        const moving = ctx.scene.spawnDrone({
            bearingDeg: boresight + 25,
            rangePx: 340,
            // Flying inward, away from its rock: the hull flies the gap open
            // rather than nose-first into it, and its closing rate is still
            // the radial rate the notch asks about. Three times cruise: a
            // cargo hull glints ~30px in range while parked, and at cruise
            // (6px a sweep, 18px across the four-sweep baseline) it never
            // outruns that, so a scan-to-scan MTI cannot tell it from the
            // parked one — it used to pass only when the glint happened to
            // fall its way. Running in at 18px a sweep it clearly does.
            facingDeg: boresight + 25 + 180,
            hull: 'cargo',
            speed: 0.3,
        });

        let parkedEverConfirmed = false;
        let movingEverConfirmed = false;
        let movingTrackedFraction = 0;
        let movingMaxConf = 0;
        let frames = 0;
        for (let i = 0; i < FRAMES_PER_SWEEP * 8; i++) {
            await ctx.frames(1);
            frames++;
            for (const track of ctx.player.radar.getTracks()) {
                if (Phaser.Math.Distance.Between(track.pos.x, track.pos.y, parked.x, parked.y) < TRACK_ON_TARGET_PX
                    && track.confidence >= 0.5) parkedEverConfirmed = true;
                if (Phaser.Math.Distance.Between(track.pos.x, track.pos.y, moving.x, moving.y) < TRACK_ON_TARGET_PX) {
                    if (track.confidence >= 0.5) movingEverConfirmed = true;
                    movingMaxConf = Math.max(movingMaxConf, track.confidence);
                    movingTrackedFraction++;
                }
            }
        }

        ctx.check('the parked hull is never confirmed', !parkedEverConfirmed);
        ctx.check('the moving hull is confirmed', movingEverConfirmed,
            `tracked ${(movingTrackedFraction / frames * 100).toFixed(0)}% of the run, `
            + `max confidence ${movingMaxConf.toFixed(2)}`);
    },
};

// (j) Chaff is volume clutter, not a wall. A cloud is lit and lets the beam
// through, so the hull behind it still answers — dimmed — and the STT gate
// follows whichever of the two echoes carries the energy. The cloud's echo is
// one resolution cell's worth of dipoles, and that cell widens with range
// (signalPath.chaffCellCrossSection): far out the cloud out-reflects the hull
// and walks the lock off onto itself, close in the hull burns through and the
// lock stays put. One helper, two ranges either side of the burn-through.
const CHAFF_FAR_RANGE_PX = 560;
const CHAFF_NEAR_RANGE_PX = 260;

async function chaffAgainstLock(ctx: TestContext, rangePx: number): Promise<{
    locked: boolean;
    // Frames (of the cloud's life) the lock was held at all.
    heldFrames: number;
    samples: number;
    // Mean distance from the lock to the hull's centre over the cloud's last
    // second, against the hull's own radius: a lock on the hull sits on its
    // near (tail) surface, about one radius off the centre; a lock the cloud
    // has taken stays with the cloud while the hull flies out of it.
    finalOffset: number;
    hullRadius: number;
}> {
    const radar = ctx.player.radar;
    const boresight = ctx.player.getDirection();
    // Running away from the player, so the cloud blooms on the side facing the
    // radar locked on it, and the hull flies on out of it.
    const drone = ctx.scene.spawnDrone({ bearingDeg: boresight, rangePx, facingDeg: boresight });

    // Acquisition is a dice roll at these ranges and a first lock may be a dud:
    // try until one holds. The question here is what chaff does to it after.
    for (let tries = 0; tries < 6 && radar.getMode() !== 'stt'; tries++) {
        await ctx.waitUntil(() => nearestTrackOffset(ctx, drone) < TRACK_ON_TARGET_PX, FRAMES_PER_SWEEP * 6);
        radar.enterStt();
        // Let the acquisition beam narrow and the lock settle on the hull.
        await ctx.frames(FRAMES_PER_SWEEP);
    }
    const locked = radar.getMode() === 'stt';

    // Under way only now, so that retried locks have not let it open the range.
    drone.setCurrentSpeed(0.15);
    drone.deployDecoy();
    const samples = Math.round(decoySettings.LIFETIME_MS / (1000 / 60) * 0.9);
    const lastSecond = 60;
    let heldFrames = 0;
    let finalSum = 0;
    let finalCount = 0;
    for (let i = 0; i < samples; i++) {
        await ctx.frames(1);
        const track = radar.getSttTrack();
        if (radar.getMode() !== 'stt' || !track) continue;
        heldFrames++;
        if (i >= samples - lastSecond) {
            finalSum += Phaser.Math.Distance.Between(track.pos.x, track.pos.y, drone.x, drone.y);
            finalCount++;
        }
    }
    return {
        locked,
        heldFrames,
        samples,
        finalOffset: finalCount > 0 ? finalSum / finalCount : Infinity,
        hullRadius: drone.getCircle().radius,
    };
}

// A lock this much further off the hull's centre than its own radius has left
// the hull: the hull has flown that far out of the cloud.
const LOCK_LEFT_HULL_PX = 30;

const chaffWalksADistantLock: GameTest = {
    name: 'Chaff walks a distant lock off the hull',
    description: `A drone running away at ${CHAFF_FAR_RANGE_PX}px throws chaff under an STT lock: `
        + 'the cloud out-reflects the hull in its resolution cell and the lock stays with the cloud.',
    async run(ctx) {
        const r = await chaffAgainstLock(ctx, CHAFF_FAR_RANGE_PX);
        ctx.check('the lock was on the hull before the chaff', r.locked);
        ctx.check('the lock is left behind on the cloud',
            r.finalOffset > r.hullRadius + LOCK_LEFT_HULL_PX,
            `lock ${formatOffset(r.finalOffset)} off the hull's centre (radius ${r.hullRadius.toFixed(0)}px), `
            + `held ${r.heldFrames}/${r.samples} frames`);
    },
};

const chaffBurnThroughCloseIn: GameTest = {
    name: 'Chaff burn-through: a close lock stays on the hull',
    description: `The same drone and chaff at ${CHAFF_NEAR_RANGE_PX}px: the cell is narrow, the slice `
        + 'of cloud beside the hull is faint, and the lock flies on with the hull.',
    async run(ctx) {
        const r = await chaffAgainstLock(ctx, CHAFF_NEAR_RANGE_PX);
        ctx.check('the lock was on the hull before the chaff', r.locked);
        ctx.check('the lock holds through the cloud', r.heldFrames > r.samples * 0.9,
            `held ${r.heldFrames}/${r.samples} frames`);
        ctx.check('the lock is still on the hull', r.finalOffset < r.hullRadius + LOCK_LEFT_HULL_PX / 2,
            `lock ${formatOffset(r.finalOffset)} off the hull's centre (radius ${r.hullRadius.toFixed(0)}px)`);
    },
};

// (k) The Doppler notch. Every echo carries its reflector's radial speed, and
// where the clutter map holds clutter the search processor filters out what
// sits at zero — the clutter, and with it any hull flying square across the
// beam. Two identical hulls beaming at the same range: one has thrown chaff,
// so it beams through the zero-Doppler clutter its own cloud filled the cells
// with, and drops out of the picture; the other beams in clear space, where
// there is no clutter, no filter, and nothing to hide in.
const DOPPLER_TEST_RANGE_PX = 340;
// A track this close to a hull is on the hull, not on the chaff cloud that
// lies a cloud's radius and more behind it.
const ON_HULL_PX = 40;

const notchHidesABeamingHullInChaff: GameTest = {
    name: 'Doppler notch: a beaming hull hides in its chaff, not in clear space',
    description: 'Two drones crossing the beam at the same range; the one that has thrown chaff '
        + 'vanishes in the clutter filter, the one in clear space stays tracked.',
    async run(ctx) {
        const boresight = ctx.player.getDirection();
        const spawnBeaming = (bearingDeg: number): Target => ctx.scene.spawnDrone({
            bearingDeg,
            rangePx: DOPPLER_TEST_RANGE_PX,
            // Square across the line of sight: no radial speed to speak of.
            facingDeg: bearingDeg + 90,
            speed: 0.1,
        });
        const hiding = spawnBeaming(boresight - 22);
        const clear = spawnBeaming(boresight + 22);
        hiding.deployDecoy();

        // One sweep for the cloud's clutter to be logged around it, then
        // watch across most of what is left of its life.
        await ctx.frames(FRAMES_PER_SWEEP * 1.5);
        // Counted in returns, not in frames with a track: one miss or one
        // lucky echo would otherwise swing the figure by a whole coast.
        const sweeps = 5;
        const [hidingSweeps, clearSweeps] = await echoSweeps(ctx, [hiding, clear], sweeps, ON_HULL_PX);
        ctx.check('the hull in clear space is seen', clearSweeps >= 1 && clearSweeps > hidingSweeps,
            `echoed on ${clearSweeps} of ${sweeps} sweeps`);
        ctx.check('the hull beaming in its chaff is notched out', hidingSweeps <= 1,
            `echoed on ${hidingSweeps} of ${sweeps} sweeps`);
    },
};

// The same notch in a rock's clutter, the geometry the Scree scenario is built
// on: two identical hulls in front of identical rocks, one crossing the beam and
// one running in. Both sit in the same clutter, so what separates them is the
// Doppler filter alone. The rock stands behind the hull, its lit face a cell or
// two beyond it.
const ROCK_NOTCH_RANGE_PX = 280;
const ROCK_NOTCH_BEHIND_PX = 135;

const notchHidesABeamingHullAtARock: GameTest = {
    name: 'Doppler notch: a hull beaming in front of a rock hides, one running in does not',
    description: 'Two drones, each in front of a rock; the one crossing the beam is lost in the clutter '
        + 'filter, the one closing on the radar is seen.',
    async run(ctx) {
        const boresight = ctx.player.getDirection();
        const spawn = (bearingDeg: number, facingDeg: number): Target => {
            ctx.scene.spawnAsteroid({ bearingDeg, rangePx: ROCK_NOTCH_RANGE_PX + ROCK_NOTCH_BEHIND_PX, radiusPx: 70 });
            return ctx.scene.spawnDrone({ bearingDeg, rangePx: ROCK_NOTCH_RANGE_PX, facingDeg, speed: 0.1 });
        };
        const beaming = spawn(boresight - 22, boresight - 22 + 90);
        const closing = spawn(boresight + 22, boresight + 22 + 180);

        // Two sweeps: the first logs the rocks' clutter, so whatever it saw of
        // either hull was seen without the filter.
        await ctx.frames(FRAMES_PER_SWEEP * 2);
        const sweeps = 8;
        const [beamingSweeps, closingSweeps] = await echoSweeps(ctx, [beaming, closing], sweeps, ON_HULL_PX);
        ctx.check('the closing hull echoes on most sweeps', closingSweeps >= sweeps / 2,
            `${closingSweeps} of ${sweeps} sweeps`);
        ctx.check('the beaming hull is mostly lost', beamingSweeps <= sweeps / 2,
            `${beamingSweeps} of ${sweeps} sweeps`);
    },
};

// A cloud blooms round the hull that threw it, so the radar on that hull looks
// out through its own chaff. The first range cells are the loudest echoes the
// range law can make; the receiver's STC flattens them and the clutter map
// (the cloud's own cell) switches the notch in on what is left. Without both
// the radar tracks its own position.
const ownChaffIsNotATrack: GameTest = {
    name: 'A radar inside its own chaff cloud does not track itself',
    description: 'The player throws chaff in an empty world and keeps sweeping: no track ever forms on '
        + 'or around its own hull while the cloud lives. A lone echo may leave a tentative one-hit '
        + 'track behind; none is ever confirmed.',
    async run(ctx) {
        ctx.player.radar.enterRws();
        ctx.player.deployDecoy();
        let nearOwnHull = 0;
        const samples = FRAMES_PER_SWEEP * 6;
        for (let i = 0; i < samples; i++) {
            await ctx.frames(1);
            const own = ctx.player.getPosition();
            // Confirmed tracks only, as in the MTI test: the filter switches
            // on with the clutter map, so the first look can leak one echo.
            if (ctx.player.radar.getTracks().some(t => t.confidence >= 0.5 &&
                Phaser.Math.Distance.Between(t.pos.x, t.pos.y, own.x, own.y) < decoySettings.RADIUS * 2)) nearOwnHull++;
        }
        ctx.check('the cloud was live round the hull', ctx.player.getActiveDecoys().length > 0);
        ctx.check('no track on or round the own hull', nearOwnHull === 0, `${nearOwnHull}/${samples} frames`);
    },
};

// (g) A missile's seeker is a radar too: once it goes active the ship it is
// homing on gets a lock warning from the missile itself, separate from the
// launching ship's own emissions.
const rwrWarnsOfMissileSeeker: GameTest = {
    name: 'RWR warns of an inbound missile seeker',
    description: 'A VIM-220 fired at a drone brings its onboard radar online at terminal range. '
        + "The drone's RWR picks the seeker up as its own emitter, locked.",
    async run(ctx) {
        const radar = ctx.player.radar;
        const drone = ctx.scene.spawnDrone({
            bearingDeg: ctx.player.getDirection(),
            rangePx: 320,
        });

        // The VIM-220 is a TWS shot: it needs a maintained track, not a lock.
        radar.enterTws();
        const tracked = await ctx.waitUntil(() => radar.getTracks().length > 0, FRAMES_PER_SWEEP * 6);
        ctx.check('player holds a TWS track to shoot on', tracked);

        radar.selectWeapon('VIM-220');
        const loadBefore = radar.getWeaponLoad('VIM-220');
        radar.shoot();
        ctx.check('missile left the rail', radar.getWeaponLoad('VIM-220') < loadBefore,
            `load ${loadBefore} -> ${radar.getWeaponLoad('VIM-220')}`);

        // The seeker comes online by closing range, so this waits out the flight.
        const warned = await ctx.waitUntil(
            () => droneSeesMissileSeeker(drone),
            FRAMES_PER_SWEEP * 15,
        );
        ctx.check('drone RWR shows the seeker as its own emitter', warned,
            `sources: ${drone.radar.rwrReceiver.getRwrSources().join(', ') || 'none'}`);

        // The seeker announces itself before it can do anything about the drone:
        // hearing a radar is one-way, so its search emission carries well past
        // the range it can actually track from. The warning only goes red once
        // the missile has the drone in its own tracking beam.
        // Only the seeker locks here: the player is in TWS, whose illumination
        // registers as a search contact, so a lock warning can only be the missile.
        const locked = await ctx.waitUntil(
            () => drone.radar.rwrReceiver.getRwrSignals().some(signal => signal.isLocked),
            FRAMES_PER_SWEEP * 10,
        );
        ctx.check('the seeker warning goes to a lock as it closes', locked);
    },
};

// A fire-and-forget round outlives the radar that launched it. The seeker wakes
// by range to the target, and the target's position is all it was left with.
const seekerWakesWithoutUplink: GameTest = {
    name: 'A VIM-220 whose launcher goes silent still wakes its seeker',
    description: 'A VIM-220 fired from TWS, at a drone outside its activation range, and the launcher straight into EMCON (every '
        + 'track wiped). The round flies to the last position it was given and locks the drone there. With the drone gone it '
        + 'searches, and past the empty point it holds its heading.',
    async run(ctx) {
        const radar = ctx.player.radar;
        const missiles = (): ActiveRadarMissile[] => ctx.scene.children.list.filter(
            (o): o is ActiveRadarMissile => o instanceof ActiveRadarMissile && o.active);
        const fireAndGoDark = async (): Promise<{ drone: Target; missile: ActiveRadarMissile | undefined }> => {
            const drone = ctx.scene.spawnDrone({ bearingDeg: ctx.player.getDirection(), rangePx: 400 });
            radar.enterTws();
            const held = await ctx.waitUntil(() => radar.getTracks().length > 0, FRAMES_PER_SWEEP * 10);
            ctx.check('player holds a TWS track to shoot on', held);
            radar.selectWeapon('VIM-220');
            ctx.check('missile left the rail', radar.shoot());
            radar.enterEmcon();
            await ctx.frames(2);
            return { drone, missile: missiles()[0] };
        };

        const { drone, missile } = await fireAndGoDark();
        ctx.check('the launcher holds no track', radar.getTracks().length === 0);
        const asleep = missile !== undefined && !missile.missileRadar.isActive();
        ctx.check('the seeker is still off', asleep);
        const locked = await ctx.waitUntil(() => missile?.missileRadar.getLockedTargetId() != null, FRAMES_PER_SWEEP * 14);
        ctx.check('it wakes and locks the drone on its own', locked);
        if (missile?.active) missile.destroy();
        drone.destroy();

        const second = await fireAndGoDark();
        second.drone.destroy();
        const woke = await ctx.waitUntil(() => second.missile?.missileRadar.isActive() ?? false, FRAMES_PER_SWEEP * 14);
        ctx.check('with the target gone it still wakes at the same range', woke);
        const passed = await ctx.waitUntil(() => second.missile !== undefined && second.missile.aimPos === undefined, FRAMES_PER_SWEEP * 14);
        ctx.check('it reaches the empty point', passed);
        const before = second.missile ? { ...second.missile.direction } : { x: 0, y: 0 };
        await ctx.frames(45);
        const after = second.missile?.direction ?? { x: 0, y: 0 };
        ctx.check('and flies on without circling it', second.missile?.active === true
            && before.x * after.x + before.y * after.y > 0.99, `cos ${(before.x * after.x + before.y * after.y).toFixed(3)}`);
    },
};

// (l) The RWR's threat library names what it hears by the emission itself.
// A VIM-220's own seeker is the missile, shown at the missile as "22"; a
// VIM-177 emits nothing, but the lock that guides it changes character the
// moment it is in flight, and the target's RWR names that lock "7" — at the
// shooter's bearing, which is the only place the warning can come from.
const rwrNamesTheMissile: GameTest = {
    name: 'RWR names the missile: 22 at its seeker, 7 at the guiding lock',
    description: "A VIM-177 under STT, then a VIM-220 from TWS, at the same drone: its RWR shows "
        + "the lock as a 7 only once the missile is in flight, and the seeker as a 22.",
    async run(ctx) {
        const radar = ctx.player.radar;
        const drone = ctx.scene.spawnDrone({ bearingDeg: ctx.player.getDirection(), rangePx: 320 });
        const missiles = (): string[] => drone.radar.rwrReceiver.getRwrSignals()
            .map(signal => signal.missile)
            .filter((m): m is string => m !== undefined);

        await ctx.waitUntil(() => radar.getTracks().length > 0, FRAMES_PER_SWEEP * 6);
        radar.enterStt();
        const lockSeen = await ctx.waitUntil(
            () => drone.radar.rwrReceiver.getRwrSignals().some(signal => signal.isLocked), FRAMES_PER_SWEEP * 2);
        ctx.check('a lock alone is not a missile', lockSeen && missiles().length === 0,
            `locked ${lockSeen}, missiles [${missiles().join(', ')}]`);

        radar.selectWeapon('VIM-177');
        radar.shoot();
        const seven = await ctx.waitUntil(() => missiles().includes('7'), FRAMES_PER_SWEEP);
        ctx.check('the guiding lock reads as a 7', seven, `missiles [${missiles().join(', ')}]`);

        // Break the lock and wait for the 7 to age out, then shoot a VIM-220
        // whose seeker comes online as it closes.
        radar.enterTws();
        await ctx.waitUntil(() => !missiles().includes('7'), FRAMES_PER_SWEEP * 3);
        await ctx.waitUntil(() => radar.getTracks().length > 0, FRAMES_PER_SWEEP * 6);
        radar.selectWeapon('VIM-220');
        radar.shoot();
        const twentyTwo = await ctx.waitUntil(() => missiles().includes('22'), FRAMES_PER_SWEEP * 15);
        ctx.check('the active seeker reads as a 22', twentyTwo, `missiles [${missiles().join(', ')}]`);
    },
};

// (h) Terrain shadows the seeker the same way it shadows the ship radar. A
// VIM-220 flown on a waypoint route — a blind shot needs no track — at a drone
// parked behind a rock: the drone hears the seeker (hearing is one-way and the
// rock stops nothing on that side), but the echo cannot come back through it,
// so no lock ever forms and the missile dies against the rock it was flown
// into. The same blind shot with the rock out of the way locks the same kind
// of hull, so the difference is the terrain, not the missile.
const seekerBlindedByTerrain: GameTest = {
    name: 'Terrain shadows the missile seeker',
    description: 'A waypoint-routed VIM-220 flown at a drone behind a rock: the drone hears the '
        + 'seeker but is never locked by it. The same shot with no rock in the way locks.',
    async run(ctx) {
        const radar = ctx.player.radar;
        const boresight = ctx.player.getDirection();

        const along = (bearingDeg: number, rangePx: number): { x: number; y: number } => {
            const rad = Phaser.Math.DegToRad(bearingDeg);
            return {
                x: ctx.player.x + Math.cos(rad) * rangePx,
                y: ctx.player.y + Math.sin(rad) * rangePx,
            };
        };
        // A full two-point route launches the VIM-220 with no track at all:
        // it flies to WP1, goes active there, and searches down the WP1→WP2
        // leg — which runs straight at the drone.
        const launchBlindRoute = (bearingDeg: number, droneRangePx: number): void => {
            radar.clearVim220Waypoints();
            radar.addVim220Waypoint(along(bearingDeg, 150));
            radar.addVim220Waypoint(along(bearingDeg, droneRangePx + 300));
        };
        const everLocked = async (drone: Target, frames: number): Promise<boolean> => {
            for (let i = 0; i < frames; i++) {
                await ctx.frames(1);
                if (drone.radar.rwrReceiver.getRwrSignals().some(s => s.isLocked)) return true;
            }
            return false;
        };

        // ── A: the rock stands between the seeker and its target ──
        ctx.scene.spawnAsteroid({ bearingDeg: boresight, rangePx: 350, radiusPx: 60 });
        const occluded = ctx.scene.spawnDrone({ bearingDeg: boresight, rangePx: 560 });

        radar.enterTws();
        radar.selectWeapon('VIM-220');
        const loadBefore = radar.getWeaponLoad('VIM-220');
        launchBlindRoute(boresight, 560);
        radar.shoot();
        ctx.check('missile left the rail', radar.getWeaponLoad('VIM-220') === loadBefore - 1,
            `load ${loadBefore} -> ${radar.getWeaponLoad('VIM-220')}`);

        // The seeker announces itself once it goes active at the first waypoint.
        // Hearing is one-way and stops for nothing, so the rock hides nothing
        // on this side: the warning arrives as an ordinary (green) contact.
        const heard = await ctx.waitUntil(
            () => droneSeesMissileSeeker(occluded),
            FRAMES_PER_SWEEP * 12,
        );
        ctx.check('the drone behind the rock hears the seeker', heard,
            `sources: ${occluded.radar.rwrReceiver.getRwrSources().join(', ') || 'none'}`);

        // The echo is another matter: it has to come back through the rock,
        // and the missile finishes against the rock long before the geometry
        // between it and the hull could ever clear. A seeker blind to terrain
        // locks the drone from the far side of the rock in exactly this window.
        const lockedThroughRock = await everLocked(occluded, FRAMES_PER_SWEEP * 10);
        ctx.check('the seeker never locks the hull behind the rock', !lockedThroughRock);

        // ── B: the same blind shot with nothing in the way ──
        // Closer than the occluded hull: at 350px the seeker already has real
        // signal margin (2.4x the floor for a reference hull at WP1) the moment
        // it goes active, so the flight time between activation and lock does
        // not depend on how small the cruiser's bow-on figure is.
        const clear = ctx.scene.spawnDrone({ bearingDeg: boresight + 90, rangePx: 350 });
        const loadB = radar.getWeaponLoad('VIM-220');
        launchBlindRoute(boresight + 90, 350);
        radar.shoot();
        const loadAfterB = radar.getWeaponLoad('VIM-220');
        let clearHeard = false;
        const locked = await ctx.waitUntil(
            () => {
                if (droneSeesMissileSeeker(clear)) clearHeard = true;
                return clear.radar.rwrReceiver.getRwrSignals().some(s => s.isLocked);
            },
            FRAMES_PER_SWEEP * 15,
        );
        ctx.check('the second shot left the rail', loadAfterB === loadB - 1,
            `load ${loadB} -> ${loadAfterB}`);
        ctx.check('the seeker was heard at all', clearHeard,
            `sources: ${clear.radar.rwrReceiver.getRwrSources().join(', ') || 'none'}`);
        ctx.check('without the rock the seeker locks the same kind of hull', locked,
            `sources: ${clear.radar.rwrReceiver.getRwrSources().join(', ') || 'none'}`);
    },
};

function formatOffset(offset: number): string {
    return Number.isFinite(offset) ? `${Math.round(offset)}px` : 'n/a';
}

// A missile seeker keys its RWR contact by its own emitter id (see MissileRadar),
// which is what separates it from the launching ship's search radar.
function droneSeesMissileSeeker(drone: Target): boolean {
    return drone.radar.rwrReceiver.getRwrSources().some(source => source.startsWith(RWR_SEEKER_KEY_PREFIX));
}

// RWR contacts age out after a couple of seconds, so "was it ever warned" has to
// be sampled every frame rather than read at the end of the run.
function watchRwr(ctx: TestContext, drone: Target, onWarned: () => void): () => void {
    const sample = (): void => {
        if (drone.radar.rwrReceiver.getRwrSignals().length > 0) onWarned();
    };
    ctx.scene.events.on(Phaser.Scenes.Events.POST_UPDATE, sample);
    return () => ctx.scene.events.off(Phaser.Scenes.Events.POST_UPDATE, sample);
}

const evolvingChaff: GameTest = {
    name: 'Chaff blooms, drifts, disperses and outlives its dispenser',
    description: 'Both sensors see a fading volume. A dense cloud still passes a close, strong return.',
    async run(ctx) {
        const drone = ctx.scene.spawnDrone({ bearingDeg: -90, rangePx: 300, facingDeg: -90, speed: 0.1 });
        drone.deployDecoy();
        const decoy = drone.getActiveDecoys()[0];
        const cloud = decoy.getCircle();
        const start = { y: cloud.y, radius: cloud.radius };
        drone.destroy();
        await ctx.frames(5);
        ctx.check('cloud still updates after hull loss', cloud.radius > start.radius && cloud.y < start.y);
        const now = ctx.scene.time.now;
        decoy.update(now + decoySettings.BLOOM_MS);
        const from = { x: cloud.x, y: cloud.y + 100 };
        const target = { x: cloud.x, y: cloud.y - 100 };
        ctx.check('full density gives the configured loss',
            Math.abs(chaffTransmission(from, target, [cloud]) - decoySettings.ONE_WAY_TRANSMISSION) < 1e-6);
        decoy.update(now + 5000);
        const faded = chaffTransmission(from, target, [cloud]);
        ctx.check('dispersion weakens the screen', cloud.radius > decoySettings.RADIUS
            && faded > decoySettings.ONE_WAY_TRANSMISSION && faded < 1);
        decoy.update(now + decoySettings.LIFETIME_MS);
        ctx.check('expired volume is transparent', chaffTransmission(from, target, [cloud]) === 1);
    },
};

const seekerCoast: GameTest = {
    name: 'Seeker sees through chaff and coasts before reacquisition',
    description: 'A moving close hull burns through. A nearer crossing return cannot immediately steal its lock.',
    async run(ctx) {
        const target = ctx.scene.spawnDrone({ bearingDeg: -90, rangePx: 115, facingDeg: -90, speed: 0.15 });
        target.deployDecoy();
        const cloud = target.getActiveDecoys()[0].getCircle();
        const seeker = new MissileRadar(250, 30);
        seeker.activate();
        const step = (other: Target) => seeker.update(ctx.player, -90, SIM_STEP_MS, [other], [cloud]);
        ctx.check('the cloud is between the seeker and hull', chaffTransmission(ctx.player, target, [cloud]) < 1);
        ctx.check('strong echo visible', step(target) === target);
        const crossing = ctx.scene.spawnDrone({ bearingDeg: -90, rangePx: 55, facingDeg: -90, speed: 0.15 });
        ctx.check('range gate rejects the nearer contact', step(crossing) === null
            && seeker.getLockedTargetId() === target.id && seeker.getEstimate() !== null);
        for (let i = 0; i < MISSILE_RADAR_MAX_MISSED_LOCK_FRAMES; i++) step(crossing);
        ctx.check('search resumes after coast', seeker.getLockedTargetId() === crossing.id);
    },
};

const turnAndLock: GameTest = {
    name: 'VIM-177 turn limit and illumination identity',
    description: 'An opposite command starts a bounded turn. A new STT lock cannot redirect the round.',
    async run(ctx) {
        const missile = ctx.scene.add.sarhMissile({ x: 300, y: 300, dirX: 1, dirY: 0 });
        missile.missileAge = 3;
        missile.targetId = 12;
        const guidance = new MissileGuidance();
        const step = (id: number) => guidance.update([missile], 100, {
            sttTrack: { id, pos: { x: 150, y: 300 }, dist: 150, dir: 0, speed: 0,
                age: 1, lastUpdate: 0, confidence: 1, history: [] },
            tracks: [], remoteTracks: [], targets: [], irSources: [], decoyCircles: [],
            gasVolumes: [], terrain: [], datalink: null, now: ctx.scene.time.now,
        });
        step(12);
        const angle = missile.angle;
        ctx.check('maximum turn in 100 ms', Math.abs(Math.abs(angle) - missile.missileTurnSpeed / 10) < 1e-5);
        ctx.check('full turn spends 75% extra without accelerating age',
            Math.abs(missile.motor.turnBurnSeconds - 0.075) < 1e-8 && missile.missileAge === 3.1);
        step(13);
        ctx.check('straight recovery adds no steering cost', Math.abs(missile.motor.turnBurnSeconds - 0.075) < 1e-8);
        ctx.check('a different track leaves the round ballistic', missile.angle === angle);
    },
};

const twsSlots: GameTest = {
    name: 'TWS protects designation and missile support until normal expiry',
    description: 'Four tracks compete for three slots. Two weak tracks have explicit tasks.',
    async run(ctx) {
        const radar = ctx.player.radar;
        ctx.scene.muteFalseAlarms();
        radar.enterTws();
        radar.setTracks([310, 390, 460, 530].map((dist, id) => ({
            id: id + 10, dist, pos: { x: ctx.player.x, y: ctx.player.y - dist },
            dir: 0, speed: 0, age: 4, lastUpdate: 0, confidence: [0.2, 0.3, 0.9, 0.8][id], history: [],
        })));
        radar.cycleDesignation();
        radar.selectWeapon('VIM-220');
        ctx.check('shot on first designation', radar.shoot());
        radar.cycleDesignation();
        await ctx.waitUntil(() => radar.getTracks().length === 3, 60);
        const ids = radar.getTracks().map(t => t.id);
        ctx.check('support, designation and best remaining track retained',
            ids.length === 3 && [10, 11, 12].every(id => ids.includes(id)), ids.join(','));
        await ctx.frames(200);
        ctx.check('priority cannot maintain an absent contact indefinitely', radar.getTracks().length === 0);
    },
};

const rayCache: GameTest = {
    name: 'Ray polygons follow motion and rotation across sensors',
    description: 'One hull moves between raycasts. Two sensors share the polygon and see the new shape.',
    async run(ctx) {
        const drone = ctx.scene.spawnDrone({ bearingDeg: -90, rangePx: 350 });
        const first = new Ray();
        const second = new Ray();
        const line = new Phaser.Geom.Line(ctx.player.x, ctx.player.y, drone.x, drone.y - 100);
        const before = first.nearestPartHit(line, drone);
        ctx.check('initial intersection', !!before);
        drone.setPosition(drone.x + 200, drone.y).setAngle(70);
        ctx.check('old line now misses', !second.nearestPartHit(line, drone));
        line.x2 = drone.x;
        line.y2 = drone.y;
        const after = second.nearestPartHit(line, drone);
        ctx.check('same storage at new location', !!after && before?.part === after.part
            && after.point.x > ctx.player.x + 120);
    },
};

const launchLimits: GameTest = {
    name: 'Launch envelope follows course, boost and turn burn',
    description: 'Check the analytic straight shots and compare a turning shot with live guidance.',
    async run(ctx) {
        const origin = { x: 300, y: 300 };
        const target = { id: 12, pos: { x: 660, y: 300 }, dist: 360, dir: 0, speed: 0,
            age: 5, lastUpdate: 0, confidence: 1, history: [] };
        const straight = estimateLaunch('VIM-177', origin, 0, target, 1)!;
        ctx.check('straight maximum and TTI', Math.abs(straight.range - 669.6) < 1 && Math.abs(straight.time! - 10.4) < 0.01);
        const cold = estimateLaunch('VIM-177', origin, 0, { ...target, speed: 0.1 }, 1)!;
        const hot = estimateLaunch('VIM-177', origin, 0, { ...target, speed: 0.1, dir: 180 }, 1)!;
        ctx.check('closing can extend launch distance beyond motor travel',
            Math.abs(hot.range - 783.6) < 1 && Math.abs(hot.time! - 374.4 / 42) < 0.01);
        ctx.check('receding loses 114 px', Math.abs(cold.range - 555.6) < 1 && Math.abs(cold.time! - 12.48) < 0.01);
        const crossing = estimateLaunch('VIM-177', origin, 0, { ...target, speed: 0.1, dir: 90 }, 1)!;
        ctx.check('crossing costs lead and turn fuel', crossing.range < straight.range && crossing.time! > straight.time!);
        const tws = estimateLaunch('VIM-220', origin, 0, { ...target, speed: 4.8 }, 48)!;
        ctx.check('TWS sweep units', Math.abs(tws.range - 468) < 1 && Math.abs(tws.time! - 15.5) < 0.01);
        const ir = estimateLaunch('VIM-90', origin, 0, target, 1)!;
        ctx.check('shorter IR motor', Math.abs(ir.range - 413.4) < 1 && Math.abs(ir.time! - (360 / 39 + 0.4)) < 0.01);
        const close = estimateLaunch('VIM-177', origin, 30, { ...target, pos: { x: 370, y: 300 } }, 1)!;
        ctx.check('boost overshoot inside outer limit', close.range > 70 && close.time === null);

        const turning = estimateLaunch('VIM-177', origin, 30, target, 1)!;
        const m = ctx.scene.add.sarhMissile({ ...origin, dirX: Math.cos(Math.PI / 6), dirY: 0.5 });
        m.targetId = target.id;
        const guidance = new MissileGuidance();
        for (let frame = 0; frame < 1140 && m.active && m.x < target.pos.x; frame++) {
            guidance.update([m], SIM_STEP_MS, {
                sttTrack: target, tracks: [], remoteTracks: [], targets: [], irSources: [],
                decoyCircles: [], gasVolumes: [], terrain: [], datalink: null, now: ctx.scene.time.now,
            });
            if (m.active) m.setPosition(m.x + m.direction.x * m.missileSpeed, m.y + m.direction.y * m.missileSpeed);
        }
        ctx.check('turning estimate follows actual guidance', turning.range < straight.range && m.active
            && Math.abs(m.y - target.pos.y) < 1 && Math.abs(m.missileAge - turning.time!) < 0.1);
        m.destroy();
    },
};

const escapeZone: GameTest = {
    name: 'No-escape zone checks a turn away and a close overshoot',
    description: 'Compare the HUD with VIM-177 guidance against a target turning from inbound to outbound at cruiser rate.',
    async run(ctx) {
        const origin = { x: 300, y: 300 };
        const target = { id: 12, pos: { x: 660, y: 300 }, dist: 360, dir: 0, speed: 0,
            age: 5, lastUpdate: 0, confidence: 1, history: [] };
        for (const [weapon, limit] of [['VIM-177', 555.6], ['VIM-220', 468], ['VIM-90', 347.4]] as const) {
            const stopped = estimateLaunch(weapon, origin, 0, target, 1)!;
            ctx.check(weapon + ' allows a stopped target to flee at cruise',
                Math.abs(stopped.noEscapeRange! - limit) < 1 && stopped.noEscapeRange! <= stopped.range);
        }
        const outbound = estimateLaunch('VIM-220', origin, 0, { ...target, speed: 4.8 }, 48)!;
        ctx.check('TWS already outbound at cruise', outbound.insideNoEscape && outbound.noEscapeRange === outbound.range);
        const overshoot = estimateLaunch('VIM-177', origin, 30, { ...target, pos: { x: 370, y: 300 } }, 1)!;
        ctx.check('no green light in a boost blind spot', overshoot.noEscapeRange! > 70 && !overshoot.insideNoEscape);

        for (const dist of [400, 700]) {
            const track = { ...target, pos: { x: origin.x + dist, y: origin.y }, dist, dir: 180, speed: 0.1 };
            const cue = estimateLaunch('VIM-177', origin, 0, track, 1)!;
            const m = ctx.scene.add.sarhMissile({ ...origin, dirX: 1, dirY: 0 });
            m.targetId = track.id;
            const guidance = new MissileGuidance();
            let hit = false;
            for (let frame = 0; frame < 1140 && m.active; frame++) {
                track.dir = Math.max(0, track.dir - 0.3);
                const angle = Phaser.Math.DegToRad(track.dir);
                track.pos.x += track.speed * Math.cos(angle);
                track.pos.y += track.speed * Math.sin(angle);
                guidance.update([m], SIM_STEP_MS, {
                    sttTrack: track, tracks: [], remoteTracks: [], targets: [], irSources: [],
                    decoyCircles: [], gasVolumes: [], terrain: [], datalink: null, now: ctx.scene.time.now,
                });
                if (!m.active) break;
                m.setPosition(m.x + m.direction.x * m.missileSpeed, m.y + m.direction.y * m.missileSpeed);
                if (Math.hypot(m.x - track.pos.x, m.y - track.pos.y) < 1) {
                    hit = true;
                    break;
                }
            }
            if (m.active) m.destroy();
            ctx.check('steady intercept at ' + dist + ' px', cue.time !== null);
            ctx.check('turn-away at ' + dist + ' px', hit === (dist === 400) && cue.insideNoEscape === hit
                && cue.noEscapeRange! > 400 && cue.noEscapeRange! < 700, JSON.stringify(cue));
        }
    },
};

const launchSelection: GameTest = {
    name: 'Launch envelope follows the next eligible track',
    description: 'A designated TWS shot hands the cue back to the nearest free track.',
    async run(ctx) {
        const radar = ctx.player.radar;
        radar.enterTws();
        radar.selectWeapon('VIM-220');
        radar.setTracks([310, 390].map((dist, id) => ({
            id: id + 10, dist, pos: { x: ctx.player.x, y: ctx.player.y - dist },
            dir: 0, speed: 0, age: 4, lastUpdate: 0, confidence: 1, history: [],
        })));
        radar.cycleDesignation();
        radar.cycleDesignation();
        ctx.check('designation', radar.getLaunchEnvelope()?.trackId === 11);
        ctx.check('launched', radar.shoot());
        ctx.check('nearest free', radar.getLaunchEnvelope()?.trackId === 10);
        radar.addVim220Waypoint({ x: ctx.player.x, y: ctx.player.y - 100 });
        ctx.check('route suppresses estimate', radar.getLaunchEnvelope() === null);
        radar.clearVim220Waypoints();
        radar.enterRws();
        ctx.check('search has no fire solution', radar.getLaunchEnvelope() === null);
    },
};

const motorBudget: GameTest = {
    name: 'VIM-177 thrust, coast and energy bleed',
    description: 'Check the same throttle and steering sequence at 30 and 60 Hz.',
    async run(ctx) {
        for (const hz of [30, 60]) {
            const m = ctx.scene.add.sarhMissile({ x: 300, y: 300, dirX: 1, dirY: 0 });
            m.targetId = 12;
            const guidance = new MissileGuidance();
            const fly = (seconds: number, turning = false) => {
                for (let i = 0; i < seconds * hz && m.active; i++) {
                    const aim = Math.atan2(m.direction.y, m.direction.x) + Math.PI / 2;
                    const pos = { x: 300 + 150 * Math.cos(aim), y: 300 + 150 * Math.sin(aim) };
                    guidance.update([m], 1000 / hz, {
                        sttTrack: turning ? { id: 12, pos, dist: 150, dir: 0, speed: 0,
                            age: 1, lastUpdate: 0, confidence: 1, history: [] } : null,
                        tracks: [], remoteTracks: [], targets: [], irSources: [], decoyCircles: [],
                        gasVolumes: [], terrain: [], datalink: null, now: ctx.scene.time.now,
                    });
                }
            };
            const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
            ctx.check('launch at 60%', near(m.missileSpeed, 0.36));
            fly(2, true);
            ctx.check('straight boost', near(m.missileSpeed, 0.6) && near(m.motor.fuel, 4) && m.angle === 0);
            fly(3);
            ctx.check('free coast', !m.motor.firing && near(m.motor.fuel, 4));
            fly(1, true);
            ctx.check('hard turn costs thrust and steering', near(m.motor.fuel, 2.25) && near(m.motor.speed, 0.3 + 0.7 * Math.exp(-0.4)));
            fly(1);
            ctx.check('one recovery second restores 12% of rated speed', near(m.motor.speed, 0.42 + 0.7 * Math.exp(-0.4))
                && near(m.motor.fuel, 1.25));
            fly(1);
            ctx.check('recovery stops at rated speed', near(m.motor.speed, 1) && near(m.motor.fuel, 2.25 - 0.7 * (1 - Math.exp(-0.4)) / 0.12));
            fly(1.5, true);
            const drySpeed = m.missileSpeed;
            fly(1);
            ctx.check('coast on empty', m.active && near(m.motor.fuel, 0) && near(m.missileSpeed, drySpeed));
            fly(4, true);
            ctx.check('turning on empty drains remaining speed at ' + hz + ' Hz', !m.active && m.missileAge < m.lifetime);
        }
    },
};

const scanBudget: GameTest = {
    name: 'TWS dwell timing and gas coverage',
    description: 'Extra pulses cost one tick each. Moving gas changes the floor across its full spine.',
    async run(ctx) {
        const antenna = new Antenna();
        const pass = (mode: 'tws' | 'rws') => {
            const angles: number[] = [];
            for (let i = 0; i < 100; i++) {
                const pulse = antenna.update(mode, 0);
                angles.push(pulse.direction);
                if (pulse.sweepComplete) break;
            }
            return angles;
        };
        pass('tws');
        const bearings = [15.25, 0, -12.1];
        antenna.scheduleDwells(bearings);
        const pulses = pass('tws');
        ctx.check('three directed pulses', pulses.length === 48 && bearings.every(b => pulses.includes(b)));
        ctx.check('no lingering dwell', pass('tws').length === 45);
        pass('rws');
        ctx.check('normal RWS cadence', pass('rws').length === 60);

        const detector = new CfarDetector();
        const line = new Phaser.Geom.Line(0, 0, 1000, 0);
        detector.setGasVolumes([{ line, radius: 40, density: 1 }]);
        const floor = (y: number) => detector.noiseFloorMultiplier({ x: 250, y }, 0);
        ctx.check('between centre and endpoint', floor(35) > 1 && floor(45) === 1);
        line.setTo(0, 100, 1000, 100);
        ctx.check('no stale gas', floor(35) === 1 && floor(100) > 1);
    },
};

const openingLayouts: GameTest = {
    name: 'Skirmish opening clearance',
    description: 'Seeded fields protect the start, forward lane and other ships.',
    async run(ctx) {
        const player = playerShipSettings.START_POSITION;
        const distance = (p: { x: number; y: number }) => Math.hypot(p.x - player.x, p.y - player.y);
        let previous = Infinity;
        for (const difficulty of ['rookie', 'regular', 'veteran'] as const) {
            const starts = skirmishStarts(difficulty);
            const ships = Object.values(starts);
            const { lead, flank } = starts;
            ctx.check(difficulty + ' staged approach', distance(lead) > RADAR_DEFAULT_RANGE_PX
                && Math.abs(lead.x - player.x) < (player.y - lead.y) * Math.tan(Math.PI / 6)
                && distance(flank) > distance(lead) + 70 && distance(flank) < previous);
            previous = distance(flank);
            const layout = (seed: number) => skirmishRocks(new Phaser.Math.RandomDataGenerator([String(seed)]),
                { width: world.WIDTH, height: world.HEIGHT }, player, ships);
            ctx.check(difficulty + ' repeatable field', JSON.stringify(layout(42)) === JSON.stringify(layout(42)));
            for (let seed = 0; seed < 100; seed++) {
                const rocks = layout(seed);
                const clear = rocks.length === 8
                    && rocks.some(r => r.position.x > player.x && r.position.y < player.y
                        && distance(r.position) <= 600 && r.speed <= .04)
                    && rocks.every(({ position: p, bodyRadius: radius }, i) =>
                        Math.abs(p.x - player.x) >= 110 + radius && distance(p) >= 400
                        && ships.every(s => Math.hypot(p.x - s.x, p.y - s.y) >= radius + 150)
                        && rocks.slice(0, i).every(r => Math.hypot(p.x - r.position.x, p.y - r.position.y)
                            >= radius + r.bodyRadius + 100));
                if (!clear) {
                    ctx.check(difficulty + ' unsafe field ' + seed, false);
                    return;
                }
            }
            ctx.check(difficulty + ' 100 clear fields', true);
        }
    },
};

export const radarTests: GameTest[] = [
    launchLimits, escapeZone, launchSelection, motorBudget, scanBudget, openingLayouts,
    evolvingChaff, seekerCoast, turnAndLock, twsSlots, rayCache,
    rwrWarnsOutsideRadarRange,
    rwrSilentFarOut,
    crossSectionDecidesRange,
    noShotAtAnUndisplayedTrack,
    gasCostsRangeNotSight,
    mediumIsPaidOnceEachWay,
    jammingShipShowsAsFalseTrack,
    isolatedJammer,
    shadowedJammer,
    staggeredLaunches,
    detachedMissiles,
    jammingBurnsThroughCloseIn,
    jammingBreaksFarLock,
    farLockHoldsUnjammed,
    closeLockBurnsThrough,
    jammerShowsAsStrobe,
    mtiMasksStationaryContact,
    chaffWalksADistantLock,
    chaffBurnThroughCloseIn,
    notchHidesABeamingHullInChaff,
    notchHidesABeamingHullAtARock,
    ownChaffIsNotATrack,
    rwrWarnsOfMissileSeeker,
    seekerWakesWithoutUplink,
    rwrNamesTheMissile,
    seekerBlindedByTerrain,
    rwrOneInterceptPerPassage,
];
