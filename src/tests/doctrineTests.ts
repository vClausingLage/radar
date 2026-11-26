import Phaser from 'phaser';
import { GameTest, TestContext } from './testHarness';
import { Target } from '../entities/ship';
import { AiUnitController } from '../controller/aiUnitController';
import type { Archetype } from '../controller/pilot';
import type { Flight, FlightTactic } from '../controller/flight';
import { BearingHunt } from '../controller/bearingHunt';
import { EmitterLocator } from '../radar/systems/modules/emitterLocator';
import { EmitterSignature, RwrReceiver } from '../radar/systems/modules/rwr';
import { RWR_TWS_REVISIT_MS } from '../radar/data/radarGameSettings';
import { targetShipSettings } from '../settings';

// In-game tests for what a pilot's personality makes of a picture: a radar heard
// but not held, the kind of radar it is, a track held out of reach, and the plan
// a flight flies under its lead's archetype.

const FRAMES_PER_SWEEP = 60;
const ARCHETYPES: Archetype[] = ['hunter', 'stalker', 'gambler', 'grinder'];

const bearingDeg = (from: { x: number; y: number }, to: { x: number; y: number }): number =>
    Phaser.Math.RadToDeg(Math.atan2(to.y - from.y, to.x - from.x));

// A ship with a brain of the given archetype and no route (free to choose).
function pilotAt(
    ctx: TestContext, archetype: Archetype, x: number, y: number, opts: { speed?: number; direction?: number } = {},
): { ship: Target; pilot: AiUnitController } {
    const ship = ctx.scene.spawnAiShip({
        x, y, direction: opts.direction ?? 0, speed: opts.speed ?? 0, side: 'friendly',
    });
    ship.controller?.destroy();
    const pilot = new AiUnitController({
        scene: ctx.scene, ship, turnRate: targetShipSettings.TURN_RATE_CRUISER, radar: ship.radar, activity: 'active', archetype,
    });
    ship.controller = pilot;
    return { ship, pilot };
}

// A radar at a fixed place, heard every frame on its true bearing.
function emitterAt(ctx: TestContext, ship: Target, at: { x: number; y: number }, signature: EmitterSignature = 'ship-radar'): () => void {
    const feed = (): void => {
        if (!ship.active || !ship.body) return;
        ship.radar.rwrReceiver.receive('emitter', bearingDeg(ship, at), false, ctx.scene.time.now, false, signature);
    };
    feed();
    ctx.scene.events.on(Phaser.Scenes.Events.UPDATE, feed);
    return () => { ctx.scene.events.off(Phaser.Scenes.Events.UPDATE, feed); };
}

const locator: GameTest = {
    name: 'Doctrine: two bearings cross only over a baseline flown across them',
    description: 'A stationary emitter 800 px off. Bearings taken flying across the line fix it; bearings taken flying '
        + 'straight at it, or of another emitter, do not, and a crossing beyond the horizon is refused.',
    async run(ctx) {
        const at = { x: 800, y: 0 };
        const fly = (dx: number, dy: number, n = 40): EmitterLocator => {
            const loc = new EmitterLocator();
            for (let i = 0; i < n; i++) {
                const from = { x: dx * i, y: dy * i };
                loc.observe('a', from, bearingDeg(from, at), i * 1000);
            }
            return loc;
        };
        const fix = fly(0, 6).fix(1180, 40000);
        ctx.check('a 234 px baseline fixes it', fix !== null && Phaser.Math.Distance.BetweenPoints(fix.pos, at) < 5,
            fix ? `${fix.pos.x.toFixed(0)}, ${fix.pos.y.toFixed(0)}, swing ${fix.spreadDeg.toFixed(1)} deg` : 'no fix');
        ctx.check('straight in gives no fix', fly(6, 0).fix(1180, 40000) === null);
        ctx.check('a short baseline gives no fix', fly(0, 6, 10).fix(1180, 10000) === null);
        ctx.check('a crossing beyond the horizon is refused', fly(0, 6).fix(500, 40000) === null);
        const other = fly(0, 6);
        other.observe('b', { x: 0, y: 240 }, 90, 41000);
        ctx.check('another emitter starts a new plot', other.fix(1180, 41000) === null);
        await ctx.frames(1);
    },
};

const signalKinds: GameTest = {
    name: 'Doctrine: the RWR tells a narrowed scan from a search by its revisit rate, on a real beam',
    description: 'An inert drone is painted by the player 450 px off, first in RWS and then in TWS. The measured paint interval '
        + 'falls below the TWS line only in TWS. The threat library names dish and transport sets.',
    async run(ctx) {
        const rwr = new RwrReceiver();
        rwr.receive('dish', 10, false, 0, false, 'surveillance-radar');
        rwr.receive('fighter', 20, false, 0);
        ctx.check('a fighter outranks a dish', rwr.getPlatformContact()?.key === 'fighter');
        rwr.receive('mule', 30, false, 0, false, 'transport-radar');
        ctx.check('kinds are read off the signature',
            rwr.getRwrSignals().map(c => c.kind).join() === 'surveillance,fighter,transport');

        const measure = async (): Promise<number[]> => {
            await ctx.frames(FRAMES_PER_SWEEP * 9);
            const out: number[] = [];
            for (let i = 0; i < FRAMES_PER_SWEEP * 4; i++) {
                await ctx.frames(1);
                const contact = drone.radar.rwrReceiver.getPlatformContact();
                if (contact?.revisitMs !== undefined) out.push(contact.revisitMs);
            }
            return out;
        };
        const drone = ctx.scene.spawnDrone({ bearingDeg: ctx.player.getDirection(), rangePx: 450 });
        ctx.player.radar.enterRws();
        const rws = await measure();
        ctx.player.radar.enterTws();
        const tws = await measure();
        const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
        ctx.check('RWS reads as a search', rws.length > 0 && Math.min(...rws) > RWR_TWS_REVISIT_MS,
            `mean ${mean(rws).toFixed(0)}, min ${Math.min(...rws).toFixed(0)} ms`);
        ctx.check('TWS reads as tracking', tws.length > 0 && mean(tws) <= RWR_TWS_REVISIT_MS, `mean ${mean(tws).toFixed(0)} ms`);
    },
};

const gamblerCrosses: GameTest = {
    name: 'Doctrine: a gambler flies a silent baseline across the bearing, fixes the emitter, then goes for it',
    description: 'A moving gambler hears a radar 900 px off. It turns across the bearing in EMCON until the bearings cross, '
        + 'then turns in; still dark while the fix is outside its ring.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const { ship, pilot } = pilotAt(ctx, 'gambler', 600, 700, { speed: 0.4 });
        const at = { x: 1500, y: 700 };
        const stop = emitterAt(ctx, ship, at);
        const off = (): number => Math.abs(Phaser.Math.Angle.WrapDegrees(ship.angle - bearingDeg(ship, at)));
        let widest = 0;
        let radiated = false;
        const turnedIn = await ctx.waitUntil(() => {
            widest = Math.max(widest, off());
            if (ship.radar.getMode() !== 'emcon' && pilot.getStateName() === 'HUNT') radiated = true;
            return widest > 55 && off() < 15;
        }, FRAMES_PER_SWEEP * 45);
        const end = { x: ship.x, y: ship.y };
        stop();
        ctx.check('it turned across the bearing', widest > 55, `${widest.toFixed(0)} deg off`);
        ctx.check('it turned in once it had the fix', turnedIn, `at ${end.x.toFixed(0)}, ${end.y.toFixed(0)}`);
        ctx.check('it was silent on the baseline', !radiated);
    },
};

const grinderHolds: GameTest = {
    name: 'Doctrine: a grinder stops and listens, looks now and then, and runs out of patience',
    description: 'The grinder hears a radar 900 px off and holds still in EMCON where the hunter flies down the bearing. '
        + 'Its plan looks once per 14.4 s, ends on patience, and ends at once when it is tracked.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const grinder = pilotAt(ctx, 'grinder', 600, 500, { speed: 0.2 });
        const hunter = pilotAt(ctx, 'hunter', 600, 1300, { speed: 0.2 });
        const stops = [grinder, hunter].map(p => emitterAt(ctx, p.ship, { x: p.ship.x + 900, y: p.ship.y }));
        await ctx.frames(FRAMES_PER_SWEEP * 8);
        ctx.check('the grinder holds, dark', grinder.ship.x - 600 < 20 && grinder.ship.radar.getMode() === 'emcon',
            `moved ${(grinder.ship.x - 600).toFixed(0)} px, ${grinder.ship.radar.getMode()}`);
        ctx.check('the hunter goes', hunter.ship.x - 600 > 60 && hunter.ship.radar.getMode() === 'rws',
            `moved ${(hunter.ship.x - 600).toFixed(0)} px, ${hunter.ship.radar.getMode()}`);
        stops.forEach(s => s());

        const heard = { kind: 'fighter' as const, tracked: false, heardAt: 0, hasFix: false, free: true };
        const plan = new BearingHunt('hold', ms => ms);
        const phases = new Map<number, string>();
        for (let t = 0; t <= 50000; t += 1000) phases.set(t, plan.phase(t, heard));
        ctx.check('dark, then a look, then out of patience',
            phases.get(5000) === 'hold' && phases.get(13000) === 'look' && phases.get(20000) === 'hold' && phases.get(47000) === 'hunt');
        const tracked = new BearingHunt('hold', ms => ms);
        tracked.phase(0, heard);
        ctx.check('tracked, it stops hiding', tracked.phase(1000, { ...heard, tracked: true }) === 'hunt');
        ctx.check('a transport is not waited for', new BearingHunt('hold', ms => ms).phase(0, { ...heard, kind: 'transport' }) === 'hunt');
        ctx.check('a routed or flight ship flies on', new BearingHunt('hold', ms => ms).phase(0, { ...heard, free: false }) === 'hunt');
    },
};

const dishIsNotHunted: GameTest = {
    name: 'Doctrine: only the hunter goes after an early-warning dish',
    description: 'Each archetype hears a surveillance radar. The hunter hunts it; the others carry on with their patrol.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const cast = ARCHETYPES.map((a, i) => ({ a, ...pilotAt(ctx, a, 500, 400 + i * 400) }));
        const stops = cast.map(p => emitterAt(ctx, p.ship, { x: p.ship.x + 900, y: p.ship.y }, 'surveillance-radar'));
        await ctx.frames(30);
        for (const { a, pilot } of cast) {
            const hunting = pilot.getStateName() === 'HUNT';
            ctx.check(`${a}: ${a === 'hunter' ? 'hunts' : 'ignores'} the dish`, hunting === (a === 'hunter'), pilot.getStateName());
        }
        stops.forEach(s => s());
    },
};

const worksTheTrack: GameTest = {
    name: 'Doctrine: a track held out of reach is worked by archetype',
    description: 'Given the same mature track 600 px off and closing: the hunter flies straight at full throttle, the gambler holds '
        + 'it off to one side, the grinder stops and lets it come, the stalker, with no cover, closes on it radiating.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const cast = ARCHETYPES.map((a, i) => ({ a, ...pilotAt(ctx, a, 600, 400 + i * 400, { speed: 0.01 }) }));
        for (const { ship } of cast) {
            ship.radar.setLoadout(targetShipSettings.LOADOUT);
            const track = {
                id: 9000 + ship.id, pos: { x: ship.x + 600, y: ship.y }, dist: 600, dir: 180, speed: 4, age: 5,
                lastUpdate: 0, confidence: 1, history: [],
            };
            // The picture is stubbed, so it is the doctrine that is measured and
            // not the dice of who detects whom first.
            ship.radar.getHostileTracks = () => [track];
        }
        const offsets = new Map<Archetype, number>();
        const seen = new Map<Archetype, Set<string>>(ARCHETYPES.map(a => [a, new Set()]));
        for (let i = 0; i < FRAMES_PER_SWEEP * 3; i++) {
            await ctx.frames(1);
            for (const { a, ship, pilot } of cast) seen.get(a)?.add(`${pilot.getStateName()}/${ship.radar.getMode()}`);
        }
        const at = (a: Archetype): { ship: Target; state: string } => {
            const p = cast.find(c => c.a === a);
            if (!p) throw new Error(a);
            return { ship: p.ship, state: p.pilot.getStateName() };
        };
        for (const { a, ship } of cast) offsets.set(a, Math.abs(Phaser.Math.Angle.WrapDegrees(ship.angle)));
        const throttle = (a: Archetype): number => at(a).ship.getCurrentSpeed() / at(a).ship.getSpeed();
        ctx.check('the hunter presses straight in', (offsets.get('hunter') ?? 99) < 3 && throttle('hunter') === 1,
            `${offsets.get('hunter')?.toFixed(1)} deg, throttle ${throttle('hunter').toFixed(2)}`);
        ctx.check('the gambler flanks to the edge of its scope', (offsets.get('gambler') ?? 0) > 14 && throttle('gambler') === 1,
            `${offsets.get('gambler')?.toFixed(1)} deg`);
        ctx.check('the grinder lets it come', throttle('grinder') === 0 && at('grinder').state === 'INVESTIGATE',
            `throttle ${throttle('grinder').toFixed(2)}, ${at('grinder').state}`);
        ctx.check('the stalker in the open closes, radar up', at('stalker').state === 'INVESTIGATE' && at('stalker').ship.radar.getMode() === 'tws'
            && throttle('stalker') > 0.5, `${at('stalker').state}/${at('stalker').ship.radar.getMode()}, throttle ${throttle('stalker').toFixed(2)}`);
    },
};

// A flight of inert hulls with one group on a stubbed link, held by the lead: the
// plan is a function of the picture, so the picture is stated.
function plannedFlight(ctx: TestContext, archetype: Archetype, y: number, rangePx: number) {
    const flight: Flight = ctx.scene.spawnFlight({ x: 600, y, direction: 0, speed: 0.1, inert: true, archetype });
    const group = { x: 600 + rangePx, y };
    const stances = new Map<number, 'defending' | 'engaged'>();
    const track = { id: 1, pos: group, dist: rangePx, dir: 180, speed: 0, age: 5, lastUpdate: 0, confidence: 1, history: [] };
    flight.datalink.groups = now => [{
        pos: { ...group },
        reports: [{ sourceId: flight.lead.id, timestamp: now, track }],
    }] as unknown as ReturnType<typeof flight.datalink.groups>;
    flight.datalink.statusOf = id => {
        const stance = stances.get(id);
        return stance ? { stance, missiles: 4 } as unknown as ReturnType<typeof flight.datalink.statusOf> : null as unknown as ReturnType<typeof flight.datalink.statusOf>;
    };
    const settle = async (): Promise<void> => {
        for (let i = 0; i < 200; i++) {
            await ctx.frames(1);
            flight.ordersFor(flight.wing, ctx.scene.time.now);
        }
    };
    return { flight, group, stances, settle };
}

const flightPlans: GameTest = {
    name: 'Doctrine: a flight opens with its lead\'s plan',
    description: 'The same group 600 px off: hunter brackets, stalker sends the silent wing, gambler feints, grinder trades shots. '
        + 'The stalker holds its shot until close; the gambler until the lead has broken; nobody leaves unprovoked.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const want: Record<Archetype, FlightTactic> = { hunter: 'bracket', stalker: 'shooterCover', gambler: 'feint', grinder: 'grinder' };
        const cast = ARCHETYPES.map((a, i) => ({ a, ...plannedFlight(ctx, a, 400 + i * 400, 600) }));
        await Promise.all(cast.map(c => c.settle()));
        for (const { a, flight } of cast) ctx.check(`${a} opens with ${want[a]}`, flight.tactic === want[a], flight.tactic);

        const now = ctx.scene.time.now;
        const of = (a: Archetype) => {
            const c = cast.find(x => x.a === a);
            if (!c) throw new Error(a);
            return c;
        };
        const wingOrders = (a: Archetype) => of(a).flight.ordersFor(of(a).flight.wing, now);
        ctx.check('the stalker wing is silent and holds its shot at 600 px', wingOrders('stalker').silent && !wingOrders('stalker').mayShoot);
        const lead = of('stalker').flight.closing(of('stalker').flight.lead, 0, now);
        const wing = of('stalker').flight.closing(of('stalker').flight.wing, 0, now);
        ctx.check('the stalker lead hangs back while the wing goes out and in', lead.speedFactor < 1 && Math.abs(wing.headingDeg) > 5,
            `lead x${lead.speedFactor}, wing ${wing.headingDeg.toFixed(0)} deg`);
        ctx.check('the gambler wing is silent and waits for the feint', wingOrders('gambler').silent && !wingOrders('gambler').mayShoot);
        ctx.check('the grinder has exactly one shooter',
            of('grinder').flight.members().filter(s => of('grinder').flight.ordersFor(s, now).mayShoot).length === 1);
        ctx.check('phases read commit and shoot', of('stalker').flight.phase(now) === 'commit' && of('grinder').flight.phase(now) === 'shoot',
            `${of('stalker').flight.phase(now)}, ${of('grinder').flight.phase(now)}`);

        // The lead reaches its turn.
        const gambler = of('gambler');
        gambler.group.x = gambler.flight.lead.x + 440;
        for (let i = 0; i < 30; i++) { await ctx.frames(1); gambler.flight.ordersFor(gambler.flight.wing, ctx.scene.time.now); }
        const later = ctx.scene.time.now;
        const turn = gambler.flight.closing(gambler.flight.lead, 0, later);
        ctx.check('the gambler lead breaks and the wing is cleared', Math.abs(turn.headingDeg) > 30
            && gambler.flight.ordersFor(gambler.flight.wing, later).mayShoot && !gambler.flight.ordersFor(gambler.flight.lead, later).mayShoot);
    },
};

const flightAborts: GameTest = {
    name: 'Doctrine: a beaten plan is dropped',
    description: 'The silent wing of a stalker and a gambler flight reports a lock on it: the stalker leaves, then comes back as a '
        + 'grinder; the gambler presses at once. A hunter flight does neither.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const cast = (['stalker', 'gambler', 'hunter'] as Archetype[]).map((a, i) => ({ a, ...plannedFlight(ctx, a, 400 + i * 400, 600) }));
        await Promise.all(cast.map(c => c.settle()));
        cast.forEach(c => c.stances.set(c.flight.wing.id, 'defending'));
        for (let i = 0; i < 90; i++) {
            await ctx.frames(1);
            cast.forEach(c => c.flight.ordersFor(c.flight.wing, ctx.scene.time.now));
        }
        const [stalker, gambler, hunter] = cast.map(c => c.flight);
        const now = ctx.scene.time.now;
        ctx.check('the stalker leaves', stalker.phase(now) === 'leave' && stalker.ordersFor(stalker.wing, now).leave === true
            && !stalker.ordersFor(stalker.lead, now).mayShoot, stalker.phase(now));
        ctx.check('the gambler presses', gambler.tactic === 'grinder', gambler.tactic);
        ctx.check('the hunter keeps its bracket', hunter.tactic === 'bracket', hunter.tactic);

        cast.forEach(c => c.stances.clear());
        for (let i = 0; i < FRAMES_PER_SWEEP * 20; i++) {
            await ctx.frames(1);
            stalker.ordersFor(stalker.wing, ctx.scene.time.now);
        }
        ctx.check('it comes back without the trick', stalker.tactic === 'grinder', stalker.tactic);
    },
};

// Every plan flown for real: a live flight and an unhurtable drone, one flight to
// a test so that no other pair's drone is a second group to sort. The plan is
// flown, the hulls stay apart and a round leaves.
const OPENERS: Record<Archetype, FlightTactic> = { hunter: 'bracket', stalker: 'shooterCover', gambler: 'feint', grinder: 'grinder' };
const plansFly: GameTest[] = ARCHETYPES.map(archetype => ({
    name: `Doctrine: a ${archetype} flight flies its plan to a shot without the hulls meeting`,
    description: `A live pair under a ${archetype} lead comes up on a silent drone 680 px ahead, flies ${OPENERS[archetype]}, stays clear of itself and fires.`,
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const flight = ctx.scene.spawnFlight({ x: 500, y: 1000, direction: 0, speed: 0.12, archetype });
        // A cargo hull, broadside: loud enough to be found out at range, where
        // the opening plans are chosen. Found late, close in, every lead but the
        // grinder takes shooter/cover instead of its own.
        const drone = ctx.scene.spawnDrone({ bearingDeg: 0, rangePx: 1, facingDeg: 90, hull: 'cargo', side: 'friendly' });
        drone.setPosition(1180, 1000);
        drone.setCollidesWith(0);
        ctx.scene.muteFalseAlarms();
        flight.lead.controller?.setRoute([{ x: 1180, y: 1000 }]);
        const rounds = (): number => flight.members().reduce((n, s) => n + (s.body
            ? s.radar.getWeaponLoad('VIM-220') + s.radar.getWeaponLoad('VIM-177') : 0), 0);
        const start = rounds();
        let closest = Infinity;
        const tactics = new Set<string>();
        const states = new Set<string>();
        const fired = await ctx.waitUntil(() => {
            const { lead, wing } = flight;
            if (!lead.body || !wing.body) return false;
            closest = Math.min(closest, Phaser.Math.Distance.BetweenPoints(lead, wing));
            tactics.add(flight.tactic);
            states.add(`${lead.controller?.getStateName()}@${Math.round(Phaser.Math.Distance.BetweenPoints(lead, drone) / 50) * 50}`);
            return rounds() < start;
        }, 6500);
        ctx.check('flew its own plan', tactics.has(OPENERS[archetype]), [...tactics].join('/'));
        ctx.check('fired', fired, [...states].join(' '));
        ctx.check('the hulls stayed clear', closest > 35, `closest ${closest.toFixed(0)} px`);
    },
}));

export const doctrineTests: GameTest[] = [
    locator, signalKinds, gamblerCrosses, grinderHolds, dishIsNotHunted, worksTheTrack, flightPlans, flightAborts, ...plansFly,
];
