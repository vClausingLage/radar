import Phaser from 'phaser';
import { GameTest, TestContext } from './testHarness';
import { Target } from '../entities/ship';
import { Ray } from '../physics/ray';
import { Antenna, PhasedArrayAntenna } from '../radar/systems/modules/antenna';
import { crossSection, scanLossFactor } from '../radar/data/signalPath';
import {
    ANTENNA_SLEW_RATE_DEG_PER_SEC,
    RADAR_DEFAULT_RANGE_PX,
    RADAR_TWO_WAY_RANGE_POWER,
} from '../radar/data/radarGameSettings';

// In-game tests for hulls: that the interceptor's dart body, not a number
// attached to it, is what makes it a small echo; that the cargo hauler is the
// big one; and that its phased array behaves as a phased array - a lock that
// snaps where a dish lags, and weakens at the edge of the gimbal where a dish
// does not.
// Every hull here is a drone placed by hand; nobody manoeuvres.

type Hull = 'cruiser' | 'cargo' | 'interceptor';

const FRAME_MS = 1000 / 60;

// A silent, uncontrolled hull `rangePx` from the player at `bearingDeg`, its
// nose `facingDeg`. Placed through the factory (the wiring under test), with
// the controller stripped as the test scene's own drones are.
function spawnHull(ctx: TestContext, hull: Hull, bearingDeg: number, rangePx: number, facingDeg: number): Target {
    const rad = Phaser.Math.DegToRad(bearingDeg);
    const drone = ctx.scene.add.target({
        x: ctx.player.x + Math.cos(rad) * rangePx,
        y: ctx.player.y + Math.sin(rad) * rangePx,
        direction: facingDeg,
        speed: 0,
        type: hull === 'cargo' ? 'cargo' : 'cruiser',
        hull,
        activity: 'inactive',
    });
    drone.controller?.destroy();
    drone.controller = undefined;
    drone.radar.setMode('emcon');
    return drone;
}

// The presented cross-section of `hull` as the player's beam meets it, from
// the body's own polygon (the figure the receiver uses), at an aspect.
function presented(ctx: TestContext, hull: Hull, aspect: 'nose' | 'beam' | 'tail'): number {
    const bearing = ctx.player.getDirection();
    const facing = bearing + (aspect === 'nose' ? 180 : aspect === 'beam' ? 90 : 0);
    const drone = spawnHull(ctx, hull, bearing, 400, facing);
    return crossSection(new Ray().getBodyPolygons(drone), ctx.player.getPosition());
}

// The range at which a hull's echo falls to the receiver's noise floor: the
// energy budget with the rated range and unit gain, so a bigger cross-section
// scales the range by its fourth root. Not a wall, as CLAUDE.md says - the
// scale on which hulls are compared.
function noiseFloorRange(rcs: number): number {
    return RADAR_DEFAULT_RANGE_PX * Math.pow(rcs, 1 / RADAR_TWO_WAY_RANGE_POWER);
}

// (a) The dart is a small echo because it is a thin hull, at every aspect,
// and the cargo hauler a big one for the same reason. No multiplier anywhere:
// both numbers are read off the Matter bodies.
const hullsDecideDetectionRange: GameTest = {
    name: 'Hull: the dart is a smaller echo than the cruiser at every aspect, the hauler the largest',
    description: 'The same three aspects of a cruiser, an interceptor and a cargo hull, measured from the '
        + 'body polygon: the dart nose-on is a sliver and is seen from far less distance; the hauler broadside '
        + 'is the picket that shows on the scope first.',
    async run(ctx) {
        const aspects = ['nose', 'beam', 'tail'] as const;
        const rcs = {} as Record<Hull, Record<typeof aspects[number], number>>;
        for (const hull of ['cruiser', 'interceptor', 'cargo'] as const) {
            rcs[hull] = { nose: 0, beam: 0, tail: 0 };
            for (const a of aspects) rcs[hull][a] = presented(ctx, hull, a);
        }
        const detail = (['cruiser', 'interceptor', 'cargo'] as const).map(h =>
            `${h}: ` + aspects.map(a => `${a} ${rcs[h][a].toFixed(2)} (${Math.round(noiseFloorRange(rcs[h][a]))}px)`).join(', ')).join(' | ');

        ctx.check('the dart is no bigger than the cruiser from any aspect',
            aspects.every(a => rcs.interceptor[a] <= rcs.cruiser[a]), detail);
        ctx.check('nose-on the dart is under 60% of the cruiser',
            rcs.interceptor.nose < 0.6 * rcs.cruiser.nose, detail);
        ctx.check('nose-on the dart is seen from well inside the cruiser\'s range',
            noiseFloorRange(rcs.interceptor.nose) < 0.9 * noiseFloorRange(rcs.cruiser.nose), detail);
        ctx.check('the cargo hauler broadside outranges the cruiser broadside',
            noiseFloorRange(rcs.cargo.beam) > noiseFloorRange(rcs.cruiser.beam), detail);
        ctx.check('the hauler is the first on the scope: broadside it outranges the dart broadside by over 20%',
            noiseFloorRange(rcs.cargo.beam) > 1.2 * noiseFloorRange(rcs.interceptor.beam), detail);
    },
};

// (b) The airframe is wired as a unit: the dart's body whatever the picture,
// a phased array, an IRST head and a rack with heat seekers; the cruiser is
// still what it was.
const interceptorIsFitted: GameTest = {
    name: 'Hull: an interceptor carries a phased array, an IRST and VIM-90s; a cruiser still does not',
    description: 'Built through the target factory: the interceptor keeps cruiser doctrine (shipType) with its own '
        + 'body, array, heat head and loadout, while the cruiser keeps the dish, no IRST and no heat seekers.',
    async run(ctx) {
        const dart = spawnHull(ctx, 'interceptor', ctx.player.getDirection(), 500, 0);
        const cruiser = spawnHull(ctx, 'cruiser', ctx.player.getDirection() + 20, 500, ctx.player.getDirection() + 200);
        const antennaOf = (t: Target) => (t.radar as unknown as { antenna: Antenna }).antenna;

        ctx.check('the interceptor flies cruiser doctrine', dart.shipType === 'cruiser' && dart.hull === 'interceptor');
        ctx.check('its radar is a phased array', antennaOf(dart) instanceof PhasedArrayAntenna);
        ctx.check('the cruiser\'s is the mechanical dish', !(antennaOf(cruiser) instanceof PhasedArrayAntenna));
        ctx.check('the interceptor has an IRST and the cruiser none', !!dart.radar.getIrst() && !cruiser.radar.getIrst());
        ctx.check('the interceptor carries VIM-90s', dart.radar.getWeaponLoad('VIM-90') > 0
            && cruiser.radar.getWeaponLoad('VIM-90') === 0);
        // The body is the traced dart even if the scene never loaded its picture.
        const bounds = dart.getBounds();
        ctx.check('the body is the narrow dart, not the round hull',
            bounds.width > 1.5 * bounds.height, `${bounds.width.toFixed(1)} x ${bounds.height.toFixed(1)}`);
    },
};

// (c) The array against the dish, same lock picture: a commanded bearing that
// runs faster than the servo can slew. The dish lags and a fast enough turn
// breaks the lock; the array is on it every frame. At the edge of the gimbal
// the array pays scan loss the dish never does.
const arrayHoldsWhereTheDishLags: GameTest = {
    name: 'Hull: the array holds through a bearing rate the dish lags, but is weaker at the gimbal edge',
    description: 'Both antennas are driven toward a bearing sweeping at twice the servo slew rate, then asked '
        + 'for the same off-nose bearing: the dish falls behind and the array does not; steered 45 degrees off '
        + 'the nose the array\'s gain factor is lower than dead ahead, the dish\'s unchanged.',
    async run(ctx) {
        const dish = new Antenna();
        const array = new PhasedArrayAntenna();
        const rateDegPerFrame = (2 * ANTENNA_SLEW_RATE_DEG_PER_SEC) / 60;
        let dishLag = 0;
        let arrayLag = 0;
        for (let i = 0; i < 40; i++) {
            const commanded = i * rateDegPerFrame;
            dishLag = Math.abs(Phaser.Math.Angle.WrapDegrees(commanded - dish.trackTo(commanded, FRAME_MS)));
            arrayLag = Math.abs(Phaser.Math.Angle.WrapDegrees(commanded - array.trackTo(commanded, FRAME_MS)));
        }

        // Off the nose: one frame's dwell on a bearing 45 degrees from the ship's heading.
        const centre = new PhasedArrayAntenna();
        const edge = new PhasedArrayAntenna();
        const mechanical = new Antenna();
        centre.trackTo(0, FRAME_MS);
        edge.trackTo(45, FRAME_MS);
        mechanical.trackTo(45, FRAME_MS);
        const centreGain = scanLossFactor(centre.scanAngleDeg(0));
        const edgeGain = scanLossFactor(edge.scanAngleDeg(0));
        const dishGain = scanLossFactor(mechanical.scanAngleDeg(0));

        const detail = `dish lags ${dishLag.toFixed(1)} deg, array ${arrayLag.toFixed(1)} deg; `
            + `gain factor dead ahead ${centreGain.toFixed(2)}, array at 45 deg ${edgeGain.toFixed(2)}, dish at 45 deg ${dishGain.toFixed(2)}`;
        ctx.check('the dish falls behind a bearing rate beyond its servo', dishLag > 3, detail);
        ctx.check('the array is on the bearing every frame', arrayLag < 1e-6, detail);
        ctx.check('at the gimbal edge the array is weaker than dead ahead', edgeGain < 0.8 * centreGain, detail);
        ctx.check('the dish pays nothing for the same angle', dishGain === 1, detail);
    },
};

// (d) The duel G.5 asks for, through the whole STT loop: the same lock picture
// with the dish fitted and with the array fitted. The target circles the player
// faster than the servo slews while the nose follows it, so neither the cone nor
// the gimbal is what decides. Then the array's price: the gain the lock's
// echo is weighed with, dead ahead and off the nose.
const arrayHoldsTheLockTheDishLoses: GameTest = {
    name: 'Hull: in a real lock the array holds a target that out-turns the dish, and pays gain off the nose',
    description: 'A cruiser is locked, then flown round the player, building up to 1.5 times the servo rate with the nose kept on it. '
        + 'The dish\'s lock breaks, the array\'s does not. Held still, the gain the array\'s dwell is weighed with '
        + 'falls off the nose while the dish\'s does not.',
    async run(ctx) {
        const radar = ctx.player.radar;
        const inner = radar as unknown as {
            antenna: Antenna;
            receiver: { processHits: (hits: unknown, pos: unknown, range: number, gain: number, ...rest: unknown[]) => unknown };
        };
        const processHits = inner.receiver.processHits.bind(inner.receiver);
        let gain = 0;
        inner.receiver.processHits = (hits, pos, range, g, ...rest) => { gain = g; return processHits(hits, pos, range, g, ...rest); };

        // The turn builds up, as a hull's does.
        const RAMP_SEC = 3;
        const DUEL_SEC = 8;
        // The player stands near the south edge, so the circle runs west, north, east.
        const START_DEG = 175;
        const DUEL_RANGE_PX = 400;
        const list = (ctx.scene as unknown as { targets: Target[] }).targets;
        const trial = async (antenna: Antenna): Promise<{ locked: boolean; heldSec: number; ahead: number; off: number }> => {
            inner.antenna = antenna;
            radar.enterRws();
            ctx.player.setAngle(START_DEG);
            const drone = ctx.scene.spawnDrone({ bearingDeg: START_DEG, rangePx: DUEL_RANGE_PX, facingDeg: START_DEG + 90 });
            let locked = false;
            for (let tries = 0; tries < 6 && !locked; tries++) {
                await ctx.waitUntil(() => radar.getTracks().length > 0, 300);
                radar.enterStt();
                locked = await ctx.waitUntil(() => radar.getMode() === 'stt' && radar.getSttTrack() !== null, 30);
            }
            await ctx.frames(60);
            const ahead = gain;
            ctx.player.setAngle(START_DEG + 25);
            await ctx.frames(20);
            const off = gain;
            ctx.player.setAngle(START_DEG);
            await ctx.frames(20);
            let heldSec = 0;
            let bearing = START_DEG;
            while (radar.getMode() === 'stt' && heldSec < DUEL_SEC) {
                const dt = ctx.scene.game.loop.delta / 1000;
                bearing += 1.5 * ANTENNA_SLEW_RATE_DEG_PER_SEC * Math.min(1, heldSec / RAMP_SEC) * dt;
                const rad = Phaser.Math.DegToRad(bearing);
                drone.setPosition(ctx.player.x + Math.cos(rad) * DUEL_RANGE_PX, ctx.player.y + Math.sin(rad) * DUEL_RANGE_PX);
                drone.setAngle(bearing + 90);
                ctx.player.setAngle(bearing);
                await ctx.frames(1);
                heldSec += dt;
            }
            list.splice(list.indexOf(drone), 1);
            drone.destroy();
            return { locked, heldSec, ahead, off };
        };
        const dish = await trial(new Antenna());
        const array = await trial(new PhasedArrayAntenna());
        const detail = `dish held ${dish.heldSec.toFixed(1)} s, array ${array.heldSec.toFixed(1)} s; `
            + `gain ahead/off nose: dish ${dish.ahead.toFixed(2)}/${dish.off.toFixed(2)}, array ${array.ahead.toFixed(2)}/${array.off.toFixed(2)}`;
        ctx.check('both were locked on', dish.locked && array.locked, detail);
        ctx.check('the dish loses the target it cannot follow', dish.heldSec < DUEL_SEC, detail);
        ctx.check('the array holds it', array.heldSec >= DUEL_SEC, detail);
        ctx.check('off the nose the array\'s gain falls', array.off < 0.97 * array.ahead, detail);
        ctx.check('and the dish\'s does not', Math.abs(dish.off - dish.ahead) < 1e-6, detail);
    },
};

// (e) The armed hauler: a warship's doctrine and rack in a hauler's body.
const armedHauler: GameTest = {
    name: 'Hull: an armed hauler fights like a cruiser in a body seen from further off',
    description: 'type cruiser with a cargo hull: cruiser doctrine and loadout, the cargo outline, and a '
        + 'broadside echo that outranges the cruiser\'s and the dart\'s.',
    async run(ctx) {
        const ship = ctx.scene.add.target({
            x: ctx.player.x + 400, y: ctx.player.y, direction: 90, speed: 0, type: 'cruiser', hull: 'cargo', activity: 'inactive',
        });
        ctx.check('cruiser doctrine, cargo hull', ship.shipType === 'cruiser' && ship.hull === 'cargo');
        ctx.check('it is armed', ship.radar.getWeaponLoad('VIM-177') + ship.radar.getWeaponLoad('VIM-220') > 0);
        const beam = noiseFloorRange(crossSection(new Ray().getBodyPolygons(ship), ctx.player.getPosition()));
        ship.controller?.destroy();
        ship.controller = undefined;
        ship.radar.setMode('emcon');
        const cruiser = noiseFloorRange(presented(ctx, 'cruiser', 'beam'));
        const dart = noiseFloorRange(presented(ctx, 'interceptor', 'beam'));
        ctx.check('broadside it is seen from further than the cruiser and the dart', beam > cruiser && beam > dart,
            `${beam.toFixed(0)} / ${cruiser.toFixed(0)} / ${dart.toFixed(0)} px`);
    },
};

export const hullTests: GameTest[] = [
    hullsDecideDetectionRange,
    interceptorIsFitted,
    arrayHoldsWhereTheDishLags,
    arrayHoldsTheLockTheDishLoses,
    armedHauler,
];
