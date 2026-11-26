import { GameTest, TestContext } from './testHarness';
import { FlightRecorder } from '../scenes/flightRecorder';
import {
    buildReport, bestOf, campaignFlown, FlightStats, FRATRICIDE_PENALTY, gradeOf, GHOST_SHOT_PENALTY,
    markCampaignFlown, recordBest, scoreOf, WON_SCORE,
} from '../scenes/flightReport';

// In-game tests for the post-flight report: the grade arithmetic and its
// thresholds, the best-per-level store (and a store that throws), and the
// recorder's counts against the events and modules they are read from.

const CLEAN: FlightStats = {
    elapsedMs: 90000, shotsFired: 2, hostileKills: 2, chaffDropped: 0, jamBursts: 0,
    timesHeard: 0, fratricides: 0, ghostShots: 0,
};

// A Storage in a Map, so a test never touches the browser's.
function fakeStorage(): Storage {
    const data = new Map<string, string>();
    return {
        get length() { return data.size; },
        clear: () => data.clear(),
        getItem: (k: string) => data.get(k) ?? null,
        key: (i: number) => [...data.keys()][i] ?? null,
        removeItem: (k: string) => { data.delete(k); },
        setItem: (k: string, v: string) => { data.set(k, v); },
    };
}

const gradeArithmetic: GameTest = {
    name: 'Report: the grade follows the thresholds, and fratricide and ghost shots cost what they say',
    description: 'A clean win is an A at 100; each ghost shot and each fratricide takes its penalty; a loss can '
        + 'be no better than a D; the letter steps at 90 / 75 / 60 / 40.',
    async run(ctx) {
        ctx.check('a clean win scores the full mark and an A', scoreOf(CLEAN, true) === WON_SCORE && gradeOf(WON_SCORE) === 'A');
        ctx.check('a ghost shot costs its penalty (a wasted round is not charged twice)',
            scoreOf({ ...CLEAN, shotsFired: 3, ghostShots: 1 }, true) === WON_SCORE - GHOST_SHOT_PENALTY);
        const fratricide = scoreOf({ ...CLEAN, shotsFired: 3, fratricides: 1 }, true);
        ctx.check('a fratricide costs its penalty and caps the win at a D', fratricide === WON_SCORE - FRATRICIDE_PENALTY && gradeOf(fratricide) === 'D', `score ${fratricide}`);
        ctx.check('a lost sortie is no better than a D', gradeOf(scoreOf(CLEAN, false)) === 'D');
        ctx.check('the letters step at 90, 75, 60, 40',
            gradeOf(90) === 'A' && gradeOf(89) === 'B' && gradeOf(75) === 'B' && gradeOf(74) === 'C'
            && gradeOf(60) === 'C' && gradeOf(59) === 'D' && gradeOf(40) === 'D' && gradeOf(39) === 'F');
    },
};

const bestPersists: GameTest = {
    name: 'Report: the best result per level is kept, and unwritable storage is survived',
    description: 'A first result is a new best, a worse one is not and leaves the stored one, a better one replaces '
        + 'it; the campaign flag round-trips; a storage that throws on every call still yields a report.',
    async run(ctx) {
        const store = fakeStorage();
        ctx.check('the first result is a best', recordBest('Level1', 70, store));
        ctx.check('a worse one is not', !recordBest('Level1', 50, store) && bestOf('Level1', store)?.score === 70);
        ctx.check('a better one replaces it', recordBest('Level1', 95, store) && bestOf('Level1', store)?.grade === 'A');
        ctx.check('levels are kept apart', bestOf('Level2', store) === null);
        ctx.check('the campaign is not flown until marked', !campaignFlown(store));
        markCampaignFlown(store);
        ctx.check('and is once marked', campaignFlown(store));

        const hostile = new Proxy({}, { get: () => () => { throw new Error('blocked'); } }) as unknown as Storage;
        const report = buildReport(CLEAN, true, 'Level1', hostile);
        ctx.check('a throwing storage still gives a graded report', report.grade === 'A' && report.lines.length > 4, report.lines.join(' | '));
    },
};

const recorderCounts: GameTest = {
    name: 'Report: the recorder counts shots, chaff, jammer bursts and hearings from their owning modules',
    description: 'A fire event, a chaff drop and a jammer burst each read as one; an emitting hostile that '
        + 'paints the player is heard once, not once per sweep; after destroy() the recorder hears nothing.',
    async run(ctx) {
        const { player, scene } = ctx;
        const recorder = new FlightRecorder(scene, player);
        const emitter = player.radar.eventEmitter;

        emitter.emitMissileFired('VIM-177', null);
        player.deployDecoy();
        player.radar.activateJammer();
        const drone = scene.spawnDrone({ bearingDeg: -90, rangePx: 400, emitting: true });
        const heard = await ctx.waitUntil(() => { recorder.update([drone]); return recorder.stats().timesHeard > 0; }, 600);
        await ctx.frames(300);
        recorder.update([drone]);
        const stats = recorder.stats();

        ctx.check('one shot fired', stats.shotsFired === 1, `${stats.shotsFired}`);
        ctx.check('a trigger pull with no radar track under it is not a ghost shot', stats.ghostShots === 0);
        ctx.check('one chaff dropped', stats.chaffDropped === 1, `${stats.chaffDropped}`);
        ctx.check('one jammer burst', stats.jamBursts === 1, `${stats.jamBursts}`);
        ctx.check('the hostile that painted the player was heard', heard);
        ctx.check('and counted once over several sweeps', stats.timesHeard === 1, `${stats.timesHeard}`);

        emitter.emitMissileFired('VIM-220', { x: drone.x + 20, y: drone.y });
        ctx.check('a shot on a track with a hull under it is not a ghost shot', recorder.stats().ghostShots === 0);
        emitter.emitMissileFired('VIM-220', { x: drone.x + 500, y: drone.y });
        ctx.check('a shot on a track with no hull under it is, designated or not', recorder.stats().ghostShots === 1);

        recorder.destroy();
        emitter.emitMissileFired('VIM-177', null);
        ctx.check('after destroy() a fire event is not counted', recorder.stats().shotsFired === 3);
    },
};

// Lock what is ahead and put a VIM-177 into it; true once it is gone.
async function shootDown(ctx: TestContext, side: 'hostile' | 'friendly', recorder: FlightRecorder): Promise<boolean> {
    const { player, scene } = ctx;
    const radar = player.radar;
    radar.enterRws();
    const drone = scene.spawnDrone({ bearingDeg: player.getDirection(), rangePx: 250, hull: 'cargo', side });
    const all = [drone];
    const until = (done: () => boolean, frames: number) => ctx.waitUntil(() => { recorder.update(all); return done(); }, frames);
    for (let tries = 0; tries < 6 && radar.getMode() !== 'stt'; tries++) {
        await until(() => radar.getTracks().length > 0, 300);
        radar.enterStt();
        await until(() => radar.getMode() === 'stt' && radar.getSttTrack() !== null, 30);
    }
    await until(() => false, 30);
    radar.selectWeapon('VIM-177');
    radar.shoot();
    const gone = await until(() => !drone.active, 900);
    await until(() => false, 5);
    return gone;
}

// Kills and fratricides, from real rounds: whose hull the round brought down.
const killsAreAttributed: GameTest = {
    name: 'Report: a hostile shot down is a kill, a friendly a fratricide, a hull lost otherwise neither',
    description: 'A VIM-177 into a hostile cargo hull, one into a friendly one, and a hostile that vanishes with no round near '
        + 'it. The counts follow the hulls\' sides and the rounds, and the Fox events equal the shots.',
    async run(ctx) {
        const recorder = new FlightRecorder(ctx.scene, ctx.player);
        let foxes = 0;
        ctx.player.radar.eventEmitter.on('missile-fired', () => { foxes++; });
        ctx.check('the hostile was shot down', await shootDown(ctx, 'hostile', recorder));
        let s = recorder.stats();
        ctx.check('one kill, no fratricide', s.hostileKills === 1 && s.fratricides === 0, JSON.stringify(s));
        ctx.check('the friendly was shot down', await shootDown(ctx, 'friendly', recorder));
        s = recorder.stats();
        ctx.check('one kill, one fratricide', s.hostileKills === 1 && s.fratricides === 1, JSON.stringify(s));
        const lost = ctx.scene.spawnDrone({ bearingDeg: 90, rangePx: 900 });
        recorder.update([lost]);
        await ctx.frames(60);
        const list = (ctx.scene as unknown as { targets: unknown[] }).targets;
        list.splice(list.indexOf(lost), 1);
        lost.destroy();
        recorder.update([]);
        ctx.check('a hull lost to nothing of ours is not a kill', recorder.stats().hostileKills === 1);
        ctx.check('every Fox call is one shot', s.shotsFired === foxes && foxes === 2, `${s.shotsFired} shots, ${foxes} calls`);
        recorder.destroy();
    },
};

// The verdict panel's post-mortem (I.2): the last minute's shots by their fate.
const postMortemOnVerdict: GameTest = {
    name: 'Report: the verdict panel tells what became of the last minute\'s shots',
    description: 'A VIM-177 is fired on a lock and hits; the verdict then carries a LAST 60 S section whose lines name the '
        + 'launch and the end of the round. A verdict with nothing logged has no such section.',
    async run(ctx) {
        const scene = ctx.scene as unknown as {
            showOutcome(text: string, color: string): void;
            recorder?: FlightRecorder;
            children: { list: unknown[] };
        };
        const panels = (): string[] => scene.children.list
            .map(c => (c as { text?: unknown }).text)
            .filter((t): t is string => typeof t === 'string');
        const recorder = scene.recorder ?? new FlightRecorder(ctx.scene, ctx.player);
        scene.recorder = recorder;
        scene.showOutcome('QUIET', '#ffffff');
        ctx.check('a quiet sortie has no post-mortem', !panels().some(t => t.includes('LAST 60 S')));
        ctx.check('the round found its target', await shootDown(ctx, 'hostile', recorder));
        scene.showOutcome('WON', '#00ff00');
        const text = panels().find(t => t.includes('LAST 60 S')) ?? '';
        const lines = text.slice(text.indexOf('LAST 60 S')).split('\n').slice(1);
        ctx.check('the post-mortem names the shot', lines.some(l => l.includes('VIM-177')), lines.join(' | ') || 'no section');
        ctx.check('and both its launch and its end', lines.filter(l => l.includes('177')).length >= 2, lines.join(' | '));
        ctx.check('every line says how long ago', lines.length > 0 && lines.every(l => /^-\d+s /.test(l)), lines.join(' | '));
    },
};

export const reportTests: GameTest[] = [gradeArithmetic, bestPersists, recorderCounts, killsAreAttributed, postMortemOnVerdict];
