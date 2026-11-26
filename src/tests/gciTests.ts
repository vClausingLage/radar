import { GameTest, TestContext } from './testHarness';
import { Track } from '../radar/data/track';
import { AudioPlayer } from '../audio/audioPlayer';
import {
    SupportRadarComms, GciContext, ContactIdentity, bullseyeOf, interceptCourse, buildVectorCall,
    groupTracks, plausibleSpike, identityKey, describeVector,
} from '../audio/supportRadarComms';

// Tests of the GCI call building. The builders are pure functions of the dish's
// tracks (position, course, speed) and the player's state, so most of these need
// no scene; the traffic rules (what may be said, when) run the real
// SupportRadarComms against a stub radio that records what it was asked to say.

const DISH_SCAN_TICKS = 360;

// A dish track: speed is px per scan, as the tracker reports it.
function track(id: number, x: number, y: number, speedPerTick = 0, dir = 0, age = 5): Track {
    return {
        id, pos: { x, y }, dist: 0, dir, speed: speedPerTick * DISH_SCAN_TICKS, age,
        lastUpdate: 0, confidence: 1, history: [],
    };
}

// Stands in for the shared AudioPlayer: takes every message unless told it is
// mid-transmission, and remembers the keys.
class StubAudio {
    playing = false;
    said: string[][] = [];
    isPlaying(): boolean { return this.playing; }
    playMessage(keys: string[]): boolean {
        if (this.playing) return false;
        this.said.push(keys);
        return true;
    }
}

function comms(): { comms: SupportRadarComms; audio: StubAudio } {
    const audio = new StubAudio();
    return { comms: new SupportRadarComms(audio as unknown as AudioPlayer), audio };
}

function context(ctx: TestContext, tracks: Track[], now: number, radioBusy = false,
    identify: (t: Track) => ContactIdentity = () => 'bogey'): GciContext {
    return { player: ctx.player, tracks, bullseye: { x: 0, y: 0 }, identify, now, radioBusy };
}

const bullseyeAndGroups: GameTest = {
    name: 'GCI: bullseye is read from the dish and contacts within a group radius are one group',
    description: 'bullseyeOf gives absolute bearing and range from the dish; chained neighbours form one group.',
    run: async ctx => {
        const east = bullseyeOf({ x: 100, y: 100 }, { x: 400, y: 100 });
        ctx.check('due east of the dish is 000 for 300', east.bearing === 0 && Math.round(east.rangePx) === 300);
        const south = bullseyeOf({ x: 0, y: 0 }, { x: 0, y: 500 });
        ctx.check('south is 090 (y grows down)', south.bearing === 90);
        const west = bullseyeOf({ x: 0, y: 0 }, { x: -200, y: -1 });
        ctx.check('bearing wraps into 000-359', west.bearing >= 0 && west.bearing < 360);

        const groups = groupTracks([track(1, 0, 0), track(2, 100, 0), track(3, 200, 0), track(4, 1000, 0)]);
        ctx.check('a chain of near neighbours is one group, the far one another',
            groups.length === 2 && groups.some(g => g.length === 3), `groups=${groups.map(g => g.length)}`);
    },
};

const interceptIsMinimumTime: GameTest = {
    name: 'GCI: the vector is the minimum-time collision course, not a pointer at the contact',
    description: 'Against a crossing target the heading leads it, and flying it meets the target at the quoted time.',
    run: async ctx => {
        const from = { x: 0, y: 0 };
        const target = { x: 600, y: 0 };
        const velocity = { x: 0, y: 1 };
        const speed = 2;
        const course = interceptCourse(from, speed, target, velocity);
        ctx.check('a solution exists', course !== null);
        if (!course) return;
        const h = course.headingDeg * Math.PI / 180;
        const me = { x: Math.cos(h) * speed * course.timeTicks, y: Math.sin(h) * speed * course.timeTicks };
        const it = { x: target.x + velocity.x * course.timeTicks, y: target.y + velocity.y * course.timeTicks };
        ctx.check('player and contact are in the same place at the quoted time',
            Math.hypot(me.x - it.x, me.y - it.y) < 1, `miss=${Math.hypot(me.x - it.x, me.y - it.y).toFixed(2)}`);
        ctx.check('the heading leads the contact (not the 0 deg line of sight)', course.headingDeg > 5 && course.headingDeg < 90,
            `heading=${course.headingDeg.toFixed(1)}`);
        ctx.check('a target that is faster and opening cannot be caught',
            interceptCourse(from, 1, target, { x: 2, y: 0 }) === null);
        const still = interceptCourse(from, speed, target, { x: 0, y: 0 });
        ctx.check('a still target is met on the line of sight', !!still && Math.abs(still.headingDeg) < 0.01 && Math.abs(still.timeTicks - 300) < 0.01);
    },
};

const vectorOrders: GameTest = {
    name: 'GCI: vector orders are vector, come left/right, or commit by turn needed and range',
    description: 'The call kind follows the signed turn from the player heading and the range to the contact.',
    run: async ctx => {
        const at = { x: 0, y: 0 };
        const ahead = buildVectorCall(at, 0, 2, track(1, 1500, 0));
        ctx.check('on the vector but far is plain VECTOR', ahead.kind === 'vector' && ahead.headingDeg === 0);
        ctx.check('on the vector and close is COMMIT', buildVectorCall(at, 0, 2, track(1, 400, 0)).kind === 'commit');
        const right = buildVectorCall(at, 0, 2, track(1, 400, 200));
        ctx.check('contact to the right is COME RIGHT with a positive turn', right.kind === 'comeRight' && right.turnDeg > 0, describeVector(right));
        const left = buildVectorCall(at, 0, 2, track(1, 400, -200));
        ctx.check('contact to the left is COME LEFT', left.kind === 'comeLeft' && left.turnDeg < 0);
        ctx.check('a contact behind is an outright VECTOR', buildVectorCall(at, 0, 2, track(1, -400, 50)).kind === 'vector');
    },
};

const spikePlausibility: GameTest = {
    name: 'GCI: SPIKE is called only for a lock the dish holds a track behind',
    description: 'A lock bearing with a dish track near it is vouched for; one with no track there is not.',
    run: async ctx => {
        const me = { x: 0, y: 0 };
        const t = [track(1, 500, 500)];
        ctx.check('lock on 045 with a track at 045 is called', plausibleSpike([45], me, t) === 45);
        ctx.check('lock on 270 with nothing there is not', plausibleSpike([270], me, t) === null);
        ctx.check('no lock, no call', plausibleSpike([], me, t) === null);

        const { comms: c, audio } = comms();
        const player = ctx.player.getPosition();
        const hostile = [track(1, player.x + 500, player.y + 500)];
        ctx.player.radar.rwrReceiver.receive('gci-test', 45, true, ctx.scene.time.now);
        const call = c.update(context(ctx, hostile, 100000, true));
        ctx.check('with the net busy a spike still reaches the HUD, unvoiced',
            !!call && call.kind === 'spike' && !call.voiced && /^SPIKE 045/.test(call.text) && audio.said.length === 0,
            call ? call.text : 'none');
    },
};

const identityWords: GameTest = {
    name: 'GCI: a bandit falls back to the hostile clip until it is recorded',
    description: 'identityKey picks the recorded word.',
    run: async ctx => {
        ctx.check('bandit without clip says hostile', identityKey('bandit', () => false) === 'gci-hostile');
        ctx.check('bandit with clip says bandit', identityKey('bandit', () => true) === 'gci-bandit');
        ctx.check('friendly keeps its own word', identityKey('friendly', () => false) === 'gci-friendly');
    },
};

const trafficRules: GameTest = {
    name: 'GCI: picture ticks are rate-limited and never go out over story traffic',
    description: 'A new group is called in bullseye, faded follows a lost track unless it was a kill, and ticks wait out the net.',
    run: async ctx => {
        const player = ctx.player.getPosition();
        const far = { x: player.x + 1500, y: player.y };
        const { comms: c, audio } = comms();
        const t0 = 200000;

        const first = c.update(context(ctx, [track(1, far.x, far.y)], t0));
        ctx.check('a matured contact is passed in bullseye', !!first && first.kind === 'contact' && /BULLSEYE/.test(first.text), first?.text ?? 'none');
        ctx.check('the call carries the bullseye words', audio.said[0]?.includes('gci-bullseye') === true);

        const again = c.update(context(ctx, [track(1, far.x, far.y)], t0 + 1000));
        ctx.check('the same contact is not called twice', again === null);

        // A new contact appears; only the gap and the net decide whether it is spoken.
        const two = [track(1, far.x, far.y), track(2, far.x, far.y + 900)];
        ctx.check('a new contact waits out the gap', c.update(context(ctx, two, t0 + 2000)) === null);
        ctx.check('and waits out story traffic', c.update(context(ctx, two, t0 + 30000, true)) === null);
        const second = c.update(context(ctx, two, t0 + 31000));
        ctx.check('then goes out', second?.kind === 'contact');

        // Quiet picture: unchanged picture is never re-ticked; a change is, after quiet.
        const three = [...two, track(3, far.x + 900, far.y)];
        ctx.check('the third contact is passed as a contact first', c.update(context(ctx, three, t0 + 45000))?.kind === 'contact');
        const busyAt = t0 + 100000;
        c.update(context(ctx, three, busyAt, true));
        const four = [...three, track(4, far.x, far.y - 900)];
        c.update(context(ctx, four, busyAt + 20000));
        const tick = c.update(context(ctx, three, busyAt + 5000));
        ctx.check('no picture tick within the quiet window after story traffic', tick === null || tick.kind !== 'picture');

        // Faded: track 2 disappears (dish loses it); a splash near track 3 suppresses it.
        c.noteSplash({ x: far.x + 900, y: far.y }, busyAt + 40000);
        const lost = c.update(context(ctx, [track(1, far.x, far.y)], busyAt + 41000));
        ctx.check('a lost track is called faded, with its last bullseye',
            !!lost && lost.kind === 'faded' && /FADED, LAST BULLSEYE/.test(lost.text), lost?.text ?? 'none');
    },
};

export const gciTests: GameTest[] = [
    bullseyeAndGroups, interceptIsMinimumTime, vectorOrders, spikePlausibility, identityWords, trafficRules,
];
