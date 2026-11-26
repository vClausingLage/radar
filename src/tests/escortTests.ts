import Phaser from 'phaser';
import { GameTest, TestContext } from './testHarness';
import { PlayerShip } from '../entities/ship';
import { Flight } from '../controller/flight';
import { Track } from '../radar/data/track';
import { PPLI_CORRELATION_PX } from '../radar/data/radarGameSettings';

// In-game tests for the player's escort (J.2): the friendly wingman on the
// player's datalink. The player is the lead of a Flight; the wing's PPLI tags
// the player's own tracks friendly with the very gate the AI flights use, the
// wing flies on the player and engages what the link shows, and it never takes
// the player for a target. A scene that asks for no escort leaves the player's
// radar without a link. The wing's controller is detached in the tests that
// want it as a fixed reflector (the geometry is the point there) and live in
// the ones about what it does. Nothing here reaches the network.

// A 60-degree RWS cone stepped 1 degree per frame: one sweep leg per 60 frames.
const FRAMES_PER_SWEEP = 60;

// A track this close to a hull is that hull's.
const TRACK_ON_HULL_PX = 45;

// How far ahead of the player the fixed wing is parked: inside the ring, and
// clear of the player's own hull.
const WING_AHEAD_PX = 250;

// How far abeam of the wing the trap's hostile sits: inside PPLI_CORRELATION_PX,
// outside the two hulls.
const ABEAM_OFFSET_PX = 55;

// The wing's cruise speed, px per step; a player who is leading flies it too.
const CRUISE_SPEED = 0.1;

type Point = { x: number; y: number };

// The player's track closest to `at`, if one lies within a hull's reach of it.
function trackNear(ctx: TestContext, at: Point, within = TRACK_ON_HULL_PX): Track | undefined {
    let best: Track | undefined;
    let bestPx = within;
    for (const track of ctx.player.radar.getTracks()) {
        const px = Phaser.Math.Distance.Between(track.pos.x, track.pos.y, at.x, at.y);
        if (px <= bestPx) { best = track; bestPx = px; }
    }
    return best;
}

// The point `rangePx` from the player along `bearingDeg`.
function pointAt(ctx: TestContext, bearingDeg: number, rangePx: number): Point {
    const rad = Phaser.Math.DegToRad(bearingDeg);
    return { x: ctx.player.x + Math.cos(rad) * rangePx, y: ctx.player.y + Math.sin(rad) * rangePx };
}

// An escort whose wing is a fixed reflector dead ahead on the player's
// boresight, its transmitter silent unless the test turns it on: the geometry
// of the friend tag, with nobody manoeuvring behind the test's back. The link
// is the real one - the player's radar and the wing's both on it.
function parkedEscort(ctx: TestContext): Flight<PlayerShip> {
    const escort = ctx.scene.spawnEscort();
    escort.wing.controller?.destroy();
    escort.wing.controller = undefined;
    escort.wing.radar.setMode('emcon');
    escort.wing.setCurrentSpeed(0);
    const at = pointAt(ctx, ctx.player.getDirection(), WING_AHEAD_PX);
    escort.wing.setPosition(at.x, at.y);
    escort.wing.setAngle(ctx.player.getDirection() + 180);
    ctx.player.radar.enterRws();
    return escort;
}

// A radar's loads, any weapon, as a number a test can compare.
function roundsLeft(ship: { radar: PlayerShip['radar'] }): number {
    return ship.radar.getWeaponLoad('VIM-220') + ship.radar.getWeaponLoad('VIM-177');
}

// (a) The tag. The wing is a hull the player's radar tracks like any other;
// the only thing that makes it a friend is its PPLI on the link. The track on
// it is tagged, stays on the list (a real echo that shadows what is behind it)
// but leaves the hostile picture; and the wing's own radar, switched on and
// pointed at the player, is no warning on the player's RWR.
const wingPpliTagsPlayerTrackFriendly: GameTest = {
    name: 'Escort: the wing\'s PPLI tags the player\'s track of it friendly, and its radar is no threat',
    description: 'A wing parked 250 px dead ahead of the player, both on one link: the player\'s track on it is '
        + 'friendly and absent from the hostile picture, and the wing\'s own search radar painting the player '
        + 'raises nothing on the RWR.',
    async run(ctx) {
        const escort = parkedEscort(ctx);
        const { wing } = escort;
        const radar = ctx.player.radar;

        const tagged = await ctx.waitUntil(() => trackNear(ctx, wing)?.friendly === true, FRAMES_PER_SWEEP * 10);
        ctx.check('the player holds a track on the wing, tagged friendly', tagged,
            JSON.stringify(trackNear(ctx, wing)?.friendly));
        ctx.check('the friendly track is left out of the hostile picture',
            !radar.getHostileTracks().some(t => Phaser.Math.Distance.Between(t.pos.x, t.pos.y, wing.x, wing.y) <= TRACK_ON_HULL_PX));

        // Now the wing radiates, nose on the player: an unfiltered RWR would
        // warn at once.
        wing.radar.enterRws();
        let warned = false;
        await ctx.waitUntil(() => {
            if (radar.rwrReceiver.getRwrSources().length > 0) warned = true;
            return false;
        }, FRAMES_PER_SWEEP * 4);
        ctx.check('the wing\'s search radar paints the player', wing.radar.isTransmitting());
        ctx.check('and the player\'s RWR hears nothing of it', !warned);
    },
};

// (b) The known trap. PPLI is a position, not an identity: whatever the radar
// finds inside the wing's gate is "the wing". A hostile that closes on the wing
// is tagged friendly, leaves the player's weapons picture, and cannot be locked
// - until it drifts clear of the gate, when it is a contact again.
const hostileInsideTheGateIsTheTrap: GameTest = {
    name: 'Escort: a hostile inside the wing\'s gate reads friendly and cannot be locked',
    description: 'A hostile hull 55 px from the parked wing is tagged friendly and no lock lands on it; moved a gate\'s '
        + 'width clear of the wing, its track is hostile again. A second hostile well clear of the wing is '
        + 'hostile throughout.',
    async run(ctx) {
        const escort = parkedEscort(ctx);
        const { wing } = escort;
        const radar = ctx.player.radar;
        const boresight = ctx.player.getDirection();

        // Abeam of the wing, a hull's width and a half off: inside the gate,
        // clear of the wing's hull (two hulls that touch are both lost).
        const beam = Phaser.Math.DegToRad(boresight + 90);
        const inGate = {
            x: wing.x + Math.cos(beam) * ABEAM_OFFSET_PX,
            y: wing.y + Math.sin(beam) * ABEAM_OFFSET_PX,
        };
        const clear = pointAt(ctx, boresight - 22, 350);
        const nearWing = ctx.scene.spawnDrone({ bearingDeg: boresight, rangePx: 1, hull: 'cargo', side: 'hostile' });
        nearWing.setPosition(inGate.x, inGate.y);
        const apart = ctx.scene.spawnDrone({ bearingDeg: boresight, rangePx: 1, hull: 'cargo', side: 'hostile' });
        apart.setPosition(clear.x, clear.y);

        const [onWing, onApart] = [() => trackNear(ctx, nearWing), () => trackNear(ctx, apart)];
        const both = await ctx.waitUntil(() => onWing() !== undefined && onApart() !== undefined, FRAMES_PER_SWEEP * 10);
        ctx.check('the radar holds tracks near the wing and well clear of it', both);
        ctx.check('the hostile within PPLI_CORRELATION_PX of the wing reads friendly',
            Phaser.Math.Distance.Between(nearWing.x, nearWing.y, wing.x, wing.y) < PPLI_CORRELATION_PX
            && onWing()?.friendly === true, JSON.stringify(onWing()?.friendly));
        ctx.check('the hostile clear of the wing does not', onApart() !== undefined && !onApart()?.friendly);

        // The lock goes to the best track the weapons picture holds - the
        // hostile that is clear of the wing - never to the friend-tagged one.
        radar.enterStt();
        const locked = radar.getSttTrack();
        ctx.check('a lock request never lands on the friend-tagged track',
            locked === null || Phaser.Math.Distance.Between(locked.pos.x, locked.pos.y, nearWing.x, nearWing.y) > TRACK_ON_HULL_PX,
            locked ? `locked on (${locked.pos.x.toFixed(0)}, ${locked.pos.y.toFixed(0)})` : 'no lock');
        radar.exitStt();
        radar.enterRws();

        // Out of the gate: a contact again, after the next look.
        const away = pointAt(ctx, boresight + 24, 380);
        nearWing.setPosition(away.x, away.y);
        const hostileAgain = await ctx.waitUntil(() => {
            const track = trackNear(ctx, nearWing);
            return track !== undefined && !track.friendly;
        }, FRAMES_PER_SWEEP * 10);
        ctx.check('clear of the gate its track is hostile again', hostileAgain);
    },
};

// (c) No link, no tag. The same wing-shaped hull, with no escort in the scene:
// the player's radar has no datalink (the way every other scene's player flies)
// and tags nothing - its track is a contact like any other, and a radar that
// paints the player is an RWR warning.
const withoutALinkNothingIsTagged: GameTest = {
    name: 'Escort: with no escort the player\'s radar has no link and tags nothing',
    description: 'A friendly hull 250 px ahead with its radar painting the player, and no escort in the scene: '
        + 'the player\'s track on it is not tagged, stays in the hostile picture, and the RWR warns.',
    async run(ctx) {
        ctx.check('the player\'s radar has no datalink', ctx.player.radar['datalink'] === null);
        const boresight = ctx.player.getDirection();
        const hull = ctx.scene.spawnDrone({
            bearingDeg: boresight, rangePx: WING_AHEAD_PX, facingDeg: boresight + 180, emitting: true, side: 'friendly',
        });
        ctx.player.radar.enterRws();

        const tracked = await ctx.waitUntil(() => trackNear(ctx, hull) !== undefined, FRAMES_PER_SWEEP * 10);
        ctx.check('the hull is tracked', tracked);
        ctx.check('and not tagged friendly', trackNear(ctx, hull)?.friendly !== true);
        ctx.check('it stays in the hostile picture',
            ctx.player.radar.getHostileTracks().some(t => Phaser.Math.Distance.Between(t.pos.x, t.pos.y, hull.x, hull.y) <= TRACK_ON_HULL_PX));
        const warned = await ctx.waitUntil(() => ctx.player.radar.rwrReceiver.getRwrSources().length > 0, FRAMES_PER_SWEEP * 4);
        ctx.check('and its radar warns the RWR', warned);
    },
};

// (d) The live wing. Flying its own controller beside a player who holds still
// it settles on its station and stays there, keeps clear of the hull, never
// takes the player for a contact and never fires.
const wingKeepsStationAndLeavesThePlayerAlone: GameTest = {
    name: 'Escort: the wing holds station on the player and never targets it',
    description: 'A live scripted wing beside a stationary player for 900 frames: it ends on its station, never '
        + 'comes within hull distance, holds no hostile track on the player, fires nothing and stays in formation.',
    async run(ctx) {
        const escort = ctx.scene.spawnEscort({ speed: CRUISE_SPEED });
        const { wing } = escort;
        ctx.player.radar.enterRws();
        const rounds = roundsLeft(wing);
        // A wing cannot stand still: it flies at least 40% of its cruise, and a
        // lead that does not move is a station it overshoots for ever. The
        // player flies at the cruise speed the wing is built for.
        ctx.player.setCurrentSpeed(CRUISE_SPEED);

        let minSeparation = Infinity;
        let onStation = 0;
        let samples = 0;
        let hostileOnPlayer = false;
        let leftFormation = '';
        await ctx.waitUntil(() => false, 300);
        for (let f = 0; f < 600; f += 20) {
            await ctx.frames(20);
            minSeparation = Math.min(minSeparation, Phaser.Math.Distance.Between(wing.x, wing.y, ctx.player.x, ctx.player.y));
            const station = escort.stationPosition();
            samples++;
            if (Phaser.Math.Distance.Between(wing.x, wing.y, station.x, station.y) <= 60) onStation++;
            if (wing.radar.getHostileTracks().some(t =>
                Phaser.Math.Distance.Between(t.pos.x, t.pos.y, ctx.player.x, ctx.player.y) <= PPLI_CORRELATION_PX)) hostileOnPlayer = true;
            const state = wing.controller?.getStateName() ?? 'none';
            if (state !== 'FORMATION' && !leftFormation) leftFormation = state;
        }
        ctx.check('the wing is alive and the player untouched', wing.active && ctx.player.active);
        ctx.check('the wing holds its station', onStation >= samples * 0.8, `${onStation}/${samples} samples on station`);
        ctx.check('the hulls never come together', minSeparation > 40, `closest ${minSeparation.toFixed(0)} px`);
        ctx.check('the wing never holds a hostile track on the player', !hostileOnPlayer);
        ctx.check('the wing fires nothing', roundsLeft(wing) === rounds, `${roundsLeft(wing)} of ${rounds} rounds`);
        ctx.check('and stays in formation', leftFormation === '', leftFormation || 'FORMATION throughout');
    },
};

// (e) The wing fights. A hostile ahead of the pair: the sort hands it to the
// wing (a human lead plays no tactic, so the single group is the wing's too),
// the wing fires, and the player's own trigger - not touched here - is
// untouched by the link.
const wingEngagesWhatTheLinkShows: GameTest = {
    name: 'Escort: the wing engages a hostile sorted to it, from its station',
    description: 'An emitting hostile 450 px ahead of the player: the flight\'s sort gives the wing the group, '
        + 'the wing launches on it, and it is still beside the player when it does.',
    async run(ctx) {
        const escort = ctx.scene.spawnEscort();
        const { wing } = escort;
        const boresight = ctx.player.getDirection();
        const drone = ctx.scene.spawnDrone({ bearingDeg: boresight, rangePx: 450, emitting: true, hull: 'cargo', side: 'hostile' });
        ctx.player.radar.enterRws();
        const rounds = roundsLeft(wing);

        let assigned = false;
        const fired = await ctx.waitUntil(() => {
            const assignment = escort.assignmentFor(wing, ctx.scene.time.now);
            if (assignment && Phaser.Math.Distance.Between(assignment.pos.x, assignment.pos.y, drone.x, drone.y) < 150) assigned = true;
            return roundsLeft(wing) < rounds;
        }, 3600);

        ctx.check('the sort gives the wing the group the link shows', assigned);
        ctx.check('the wing launches on it', fired, `${roundsLeft(wing)} of ${rounds} rounds`);
        ctx.check('the flight flies no tactic with a human lead', escort.tactic === 'formation', escort.tactic);
        ctx.check('and the wing was still beside the player',
            Phaser.Math.Distance.Between(wing.x, wing.y, ctx.player.x, ctx.player.y) < 250,
            `${Phaser.Math.Distance.Between(wing.x, wing.y, ctx.player.x, ctx.player.y).toFixed(0)} px`);
        ctx.check('the player\'s own rails are untouched by the link', roundsLeft(ctx.player) === 6);
    },
};

export const escortTests: GameTest[] = [
    wingPpliTagsPlayerTrackFriendly,
    hostileInsideTheGateIsTheTrap,
    withoutALinkNothingIsTagged,
    wingKeepsStationAndLeavesThePlayerAlone,
    wingEngagesWhatTheLinkShows,
];
