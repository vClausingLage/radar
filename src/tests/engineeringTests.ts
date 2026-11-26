import Phaser from 'phaser';
import { GameTest, TestContext } from './testHarness';
import { Receiver } from '../radar/systems/modules/receiver';
import { CfarDetector } from '../radar/systems/modules/cfarDetector';
import { Antenna, PhasedArrayAntenna } from '../radar/systems/modules/antenna';
import { TrackingComputer } from '../radar/systems/modules/trackingComputer';
import { EngineeringLog } from '../radar/data/engineeringLog';
import { RadarEventEmitter } from '../radar/systems/game/radarEventEmitter';
import { EngineeringConsole } from '../radar/renderer/engineeringConsole';
import { BeamHit, HitDecision, RadarReturn } from '../radar/data/radarReturn';
import {
    ANTENNA_SLEW_RATE_DEG_PER_SEC,
    ENGINEERING_LOG_MAX_EVENTS,
    ENGINEERING_LOG_WINDOW_MS,
    SIM_STEP_MS,
    STT_LOCK_BREAK_FRAMES,
    TRACK_SCAN_LOG_LENGTH,
} from '../radar/data/radarGameSettings';

// In-game tests for the explanatory layer: that narrating the signal path
// changes none of its outcomes (same dice, same order), that a radar nobody
// listens to builds nothing, that the log is bounded, that the tracker's
// per-contact history is bounded, and that the console costs nothing off.

// A 60-degree RWS cone stepped 1 degree per frame: one sweep leg per 60 frames.
const FRAMES_PER_SWEEP = 60;

// Run `fn` with Math.random replaced by a fixed stream, so two runs can be
// compared draw for draw, and report the next value the stream would give
// afterwards (equal next values = equal number of draws consumed).
function withStream<T>(seed: number, fn: () => T): { value: T; next: number } {
    const saved = Math.random;
    let a = seed >>> 0;
    Math.random = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try {
        const value = fn();
        return { value, next: Math.random() };
    } finally {
        Math.random = saved;
    }
}

function hit(x: number, y: number, crossSection = 1): BeamHit {
    return {
        point: new Phaser.Math.Vector2(x, y), crossSection, transmission: 1, radialSpeed: 0,
    };
}

function ret(x: number, y: number, signal = 2): RadarReturn {
    return { point: new Phaser.Math.Vector2(x, y), range: Math.hypot(x, y), angle: 0, signal };
}

// (a) The receiver explains itself without changing its mind.
const reportingChangesNothing: GameTest = {
    name: 'Engineering: reporting a decision leaves the receiver\'s returns and dice untouched',
    description: 'The same dwells, processed with and without a reporter on one fixed random stream: the same '
        + 'returns come out, the stream has been drawn from the same number of times, and each report carries the '
        + 'notch, scintillation and CFAR factors that make up its judged figure.',
    async run(ctx) {
        const receiver = new Receiver();
        const dwells: BeamHit[][] = [];
        for (let i = 0; i < 40; i++) {
            const range = 250 + i * 12;
            dwells.push([hit(range, 0, 2), hit(range + 3, 6, 2), hit(range * 0.5, -range * 0.4, 0.6)]);
        }
        const notch = (_p: { x: number; y: number }, speed: number) => (speed === 0 ? 0.5 : 1);
        const floor = () => 1.4;
        const run = (report?: (d: HitDecision) => void) => dwells.map(d =>
            receiver.processHits(d, { x: 0, y: 0 }, 700, 1, floor, notch, report));

        const decisions: HitDecision[] = [];
        const quiet = withStream(7, () => run());
        const loud = withStream(7, () => run(d => decisions.push(d)));

        const same = JSON.stringify(quiet.value) === JSON.stringify(loud.value);
        ctx.check('identical returns with and without a reporter', same);
        ctx.check('the stream was drawn from the same number of times', quiet.next === loud.next,
            `${quiet.next} vs ${loud.next}`);
        ctx.check('every group produced a report', decisions.length > 0, `${decisions.length} reports`);
        const consistent = decisions.every(d =>
            Math.abs(d.judged - d.echo * d.notch * d.scintillation / d.floor) < 1e-9 * Math.max(1, d.judged));
        ctx.check('judged = echo x notch x scintillation / floor in every report', consistent);
        ctx.check('the notch factor is what the filter passed', decisions.every(d => Math.abs(d.notch - 0.5) < 1e-9));
        ctx.check('the floor factor is what the CFAR gave', decisions.every(d => d.floor === 1.4));
    },
};

// (b) setFalseAlarmFactor is real.
const falseAlarmFactor: GameTest = {
    name: 'Engineering: the false-alarm factor scales the thermal rate, and factor 1 is the standard detector',
    description: 'One fixed stream through rollFalseAlarm: an explicit factor of 1 gives exactly the default '
        + 'detector\'s phantoms; a factor of 40 gives several times as many.',
    async run(ctx) {
        const cfar = new CfarDetector();
        const count = (factor: number | undefined) => withStream(11, () => {
            const phantoms: (RadarReturn | null)[] = [];
            for (let i = 0; i < 20000; i++) {
                phantoms.push(factor === undefined
                    ? cfar.rollFalseAlarm({ x: 0, y: 0 }, i % 360, 900, 0)
                    : cfar.rollFalseAlarm({ x: 0, y: 0 }, i % 360, 900, 0, factor));
            }
            return phantoms;
        });
        const standard = count(undefined);
        const one = count(1);
        const forty = count(40);
        const n = (r: { value: (RadarReturn | null)[] }) => r.value.filter(p => p).length;
        ctx.check('factor 1 is bit-identical to the default detector',
            JSON.stringify(standard.value) === JSON.stringify(one.value) && standard.next === one.next);
        ctx.check('factor 40 raises the false-alarm count several times over', n(forty) > 5 * Math.max(1, n(standard)),
            `standard ${n(standard)}, x40 ${n(forty)}`);
    },
};

// (c) The log is a bounded minute.
const logIsBounded: GameTest = {
    name: 'Engineering: the event log keeps the last 60 s and no more than its ceiling',
    description: 'Events pushed through an emitter over three minutes: nothing older than 60 s before the newest '
        + 'survives, a burst of thousands in one instant stops at the ceiling, and eventsSince reads a window.',
    async run(ctx) {
        const emitter = new RadarEventEmitter();
        const log = new EngineeringLog(emitter);
        for (let t = 0; t <= 180000; t += 500) emitter.emitEngineering({ at: t, source: 'receiver', text: `t${t}` });
        const all = log.eventsSince(0);
        ctx.check('the oldest kept event is within 60 s of the newest', all[0].at >= 180000 - ENGINEERING_LOG_WINDOW_MS,
            `oldest ${all[0].at}`);
        ctx.check('the newest event is kept', all[all.length - 1].at === 180000);
        ctx.check('eventsSince cuts the window', log.eventsSince(170000).length === 21,
            `${log.eventsSince(170000).length} events`);
        for (let i = 0; i < ENGINEERING_LOG_MAX_EVENTS * 3; i++) {
            emitter.emitEngineering({ at: 180001, source: 'tracker', text: `burst ${i}` });
        }
        ctx.check('a same-instant burst stops at the ceiling', log.size() <= ENGINEERING_LOG_MAX_EVENTS, `${log.size()}`);
        ctx.check('recent() returns the newest, oldest first',
            log.recent(2)[1].text === `burst ${ENGINEERING_LOG_MAX_EVENTS * 3 - 1}`);
        log.destroy();
        ctx.check('a destroyed log leaves no listener', !emitter.hasListener('engineering'));
    },
};

// (d) The tracker narrates and keeps a bounded history.
const trackerNarrates: GameTest = {
    name: 'Engineering: the tracker narrates a track\'s birth, miss and drop, and its scan log stays bounded',
    description: 'A TrackingComputer fed one plot, then silence: with an observer it says started, no echo and '
        + 'dropped; with the scan log on a track\'s history never exceeds its cap; with neither switched on a '
        + 'track carries no history at all.',
    async run(ctx) {
        const lines: string[] = [];
        const tracker = new TrackingComputer();
        tracker.setObserver(t => lines.push(t));
        tracker.setScanLog(true);
        tracker.update([ret(300, 0)], { x: 0, y: 0 }, { now: 100 });
        for (let i = 0; i < 6; i++) tracker.update([], { x: 0, y: 0 }, { now: 200 + i });
        ctx.check('a birth is narrated', lines.some(l => l.includes('started')), lines.join(' | '));
        ctx.check('a first miss is narrated once', lines.filter(l => l.includes('no echo')).length === 1);
        ctx.check('the drop is narrated', lines.some(l => l.includes('dropped')));

        const long = new TrackingComputer();
        long.setScanLog(true);
        for (let i = 0; i < TRACK_SCAN_LOG_LENGTH * 3; i++) long.update([ret(300, 0)], { x: 0, y: 0 }, { now: i });
        const log = long.getTracks()[0].scanLog ?? [];
        ctx.check('the scan log is capped', log.length === TRACK_SCAN_LOG_LENGTH, `${log.length}`);
        ctx.check('the newest dwell is last and believed',
            log[log.length - 1].outcome === 'hit' && log[log.length - 1].signal === 2);

        const bare = new TrackingComputer();
        bare.update([ret(300, 0)], { x: 0, y: 0 });
        ctx.check('without the switch a track carries no history', bare.getTracks()[0].scanLog === undefined);
    },
};

// (e) The servo's limit is reported by the dish.
const servoLimit: GameTest = {
    name: 'Engineering: a dish out-run by its command reports saturation and lag; an array never does',
    description: 'A mechanical Antenna is commanded 90 degrees away: it steps at the slew rate, reports the servo '
        + 'saturated and the remaining lag; a small command is followed exactly. A phased array reports neither.',
    async run(ctx) {
        const dish = new Antenna();
        dish.trackTo(0, SIM_STEP_MS);
        dish.trackTo(90, SIM_STEP_MS);
        const step = ANTENNA_SLEW_RATE_DEG_PER_SEC * SIM_STEP_MS / 1000;
        ctx.check('a far command saturates the servo', dish.isServoSaturated());
        ctx.check('the lag is the command less one slew step', Math.abs(dish.trackLagDeg() - (90 - step)) < 1e-6,
            `${dish.trackLagDeg()}`);
        dish.resetTracking();
        dish.trackTo(0, SIM_STEP_MS);
        dish.trackTo(step / 2, SIM_STEP_MS);
        ctx.check('a command within one step is followed without saturation',
            !dish.isServoSaturated() && dish.trackLagDeg() === 0);
        const array = new PhasedArrayAntenna();
        array.trackTo(0, SIM_STEP_MS);
        array.trackTo(90, SIM_STEP_MS);
        ctx.check('an array has no servo to saturate', !array.isServoSaturated() && array.trackLagDeg() === 0);
    },
};

// (f) In the running game: the player narrates, an AI radar pays nothing.
const playerNarratesAiDoesNot: GameTest = {
    name: 'Engineering: the player\'s radar narrates a sweep as budgets; an AI radar has no listener and no history',
    description: 'One drone ahead. After a few sweeps the player\'s log holds receiver lines carrying the notch, '
        + 'scintillation and CFAR factors, and its track has a bounded scan log; the drone\'s own radar has '
        + 'nobody listening and its tracks carry no history.',
    async run(ctx) {
        const player = ctx.player.radar;
        const drone = ctx.scene.spawnDrone({ bearingDeg: ctx.player.getDirection(), rangePx: 280, hull: 'cargo', speed: 0.2 });
        await ctx.frames(FRAMES_PER_SWEEP * 5);

        const log = player.getEngineeringLog();
        const rx = log.recent(200).filter(e => e.source === 'receiver');
        ctx.check('the player\'s radar logged receiver decisions', rx.length > 0, `${log.size()} events`);
        ctx.check('a line carries the budget factors',
            rx.some(e => e.text.includes('notch') && e.text.includes('scint') && e.text.includes('CFAR')),
            rx[0]?.text ?? 'no line');
        const mine = player.getTracks();
        ctx.check('the player\'s track keeps a scan log within its cap',
            mine.length > 0 && mine.every(t => (t.scanLog?.length ?? 0) > 0 && (t.scanLog?.length ?? 0) <= TRACK_SCAN_LOG_LENGTH),
            mine.map(t => t.scanLog?.length).join(','));
        ctx.check('the player\'s tracker lines were logged', log.recent(200).some(e => e.source === 'tracker'));

        ctx.check('the AI radar has no engineering listener', !drone.radar.eventEmitter.hasListener('engineering'));
        ctx.check('no AI track carries a scan log', drone.radar.getTracks().every(t => t.scanLog === undefined));
    },
};

// (g) Lock break, with its cause.
const lockBreakCause: GameTest = {
    name: 'Engineering: a lock that starves breaks with its cause in the log',
    description: 'Lock a drone in STT, then take it away: once the starved frames pass the break threshold (or the '
        + 'tracker gives the track up) the log holds a lock-break line that says why.',
    async run(ctx) {
        const radar = ctx.player.radar;
        const drone = ctx.scene.spawnDrone({ bearingDeg: ctx.player.getDirection(), rangePx: 220, hull: 'cargo' });
        await ctx.waitUntil(() => radar.getTracks().length > 0, FRAMES_PER_SWEEP * 6);
        radar.enterStt();
        const locked = await ctx.waitUntil(() => radar.getMode() === 'stt' && radar.getSttTrack() !== null, 30);
        ctx.check('the lock was made', locked);
        await ctx.frames(30);
        // Behind the player, far outside the cone: nothing comes back, and
        // the dish is told to follow a prediction that leaves the gimbal.
        drone.setPosition(ctx.player.x - 2000, ctx.player.y);
        const broke = await ctx.waitUntil(() => radar.getMode() !== 'stt', STT_LOCK_BREAK_FRAMES * 3);
        ctx.check('the lock broke', broke, radar.getMode());
        const line = radar.getEngineeringLog().recent(100).find(e => e.text.includes('lock break'));
        ctx.check('a lock-break line names its cause', !!line && /cause|gimbal|gone from the tracker/.test(line.text),
            line?.text ?? 'no line');
    },
};

function textObjects(ctx: TestContext): Phaser.GameObjects.Text[] {
    return ctx.scene.children.list.filter(c => c instanceof Phaser.GameObjects.Text) as Phaser.GameObjects.Text[];
}

// (h) The console is free while off, and shuts down clean.
const consoleToggle: GameTest = {
    name: 'Engineering: the console is off by default, creates its text on first use, pins to the screen and shuts down clean',
    description: 'new EngineeringConsole(scene, radar): no Text object exists until G is pressed; pressed, a '
        + 'visible panel appears with the narration; at 2x camera zoom it is scaled to half so its glyphs keep '
        + 'their size; G again hides it; destroy() leaves no Text and no key listener.',
    async run(ctx) {
        const keyboard = ctx.scene.input.keyboard;
        const listenersBefore = keyboard?.listenerCount('keydown-G') ?? 0;
        const textsBefore = textObjects(ctx).length;
        // The player's ship carries a console of its own (shipFactory), which G
        // toggles too: look only at the text of the panel under test.
        const panel = new EngineeringConsole(ctx.scene, ctx.player.radar);
        ctx.scene.spawnDrone({ bearingDeg: ctx.player.getDirection(), rangePx: 280, hull: 'cargo', speed: 0.2 });
        await ctx.frames(FRAMES_PER_SWEEP * 2);
        ctx.check('off by default', !panel.isEnabled());
        ctx.check('no Text object exists while it is off', textObjects(ctx).length === textsBefore);

        keyboard?.emit('keydown-G');
        await ctx.frames(FRAMES_PER_SWEEP * 3);
        const own = (panel as unknown as { text: Phaser.GameObjects.Text | null }).text;
        const shown = textObjects(ctx).filter(t => t === own && t.text.startsWith('ENGINEERING'));
        ctx.check('G switches it on and creates one visible panel', panel.isEnabled() && shown.length === 1 && shown[0].visible);
        ctx.check('the panel shows narration', (shown[0]?.text.split('\n').length ?? 0) > 2, shown[0]?.text ?? '');

        const cam = ctx.scene.cameras.main;
        const zoomBefore = cam.zoom;
        cam.setZoom(2);
        await ctx.frames(2);
        ctx.check('under 2x zoom the panel is scaled by 1/2', Math.abs((shown[0]?.scaleX ?? 0) - 0.5) < 1e-6,
            `${shown[0]?.scaleX}`);
        cam.setZoom(zoomBefore);

        keyboard?.emit('keydown-G');
        ctx.check('G again hides it', !panel.isEnabled() && !shown[0].visible);

        panel.destroy();
        ctx.check('destroy leaves no panel Text', !textObjects(ctx).includes(shown[0]));
        ctx.check('destroy removes its key listener', (keyboard?.listenerCount('keydown-G') ?? 0) === listenersBefore);
    },
};

export const engineeringTests: GameTest[] = [
    reportingChangesNothing,
    falseAlarmFactor,
    logIsBounded,
    trackerNarrates,
    servoLimit,
    playerNarratesAiDoesNot,
    lockBreakCause,
    consoleToggle,
];
