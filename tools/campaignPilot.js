// Run in a fresh dev tab. Replaces the active scene and returns to the menu.
// await (await import('/tools/campaignPilot.js')).flyCampaign()
import Phaser from 'phaser';
import { playerShipSettings } from '../src/settings';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;

// Steer with the stick and step the same throttle detents as the player.
// The pilot knows objective positions but needs Disco or visual ID for combat.
function fly(scene, level, state, seconds) {
    const p = scene.player;
    const radar = p.radar;
    if (!scene.isReadyForFlight()) {
        scene.startup.pressNext();
        return;
    }
    let goal = { x: 2300, y: 3300 };
    let slow = false;
    if (scene.airborneAt !== undefined) {
        state.launch ??= seconds;
        if (level === 1) {
            // Hold just inside the bend where all three freighters turn for home.
            goal = { x: 2960, y: 2950 };
            slow = distance(p, goal) < 70;
        } else if (level === 2) {
            const tow = scene.phase === 'tow' || scene.phase === 'home';
            const ship = scene.lantern;
            goal = tow ? { x: 2100, y: 3420 } : { x: ship.x + 75, y: ship.y + 55 };
            if (tow) state.hook ??= seconds;
            slow = distance(p, goal) < 65;
        } else {
            goal = { x: 1520, y: 2480 };
            slow = distance(p, goal) < 80;
        }
    }

    const contacts = scene.hostiles.filter(s => s.active && scene.declaredHostile.has(s.id))
        .sort((a, b) => distance(p, a) - distance(p, b));
    const target = contacts.find(s => s.id === state.support && seconds < state.nextShot)
        ?? contacts[0];
    if (target) {
        state.contact ??= seconds;
        const range = distance(p, target);
        if (level === 3 || (level === 2 && range < 740 && scene.phase === 'tow')) {
            goal = target;
            slow = range < 380;
        }
        // Use a TWS shot first, then illuminate if the target survives.
        const useTws = range > 300 && radar.getWeaponLoad('VIM-220') > 0 && seconds >= state.nextShot;
        if (useTws && radar.getMode() !== 'tws') radar.enterTws();
        if (useTws && range < 500) {
            radar.selectWeapon('VIM-220');
            const solution = radar.getLaunchEnvelope();
            const cue = radar.getTracks().find(t => t.id === solution?.trackId);
            if (cue && solution.time != null && distance(cue.pos, target) < 65 && radar.shoot()) {
                state.shots.push([seconds, 'VIM-220', Math.round(range)]);
                state.nextShot = seconds + Math.max(10, solution.time + 1);
            }
        }
        const lock = radar.getSttTrack();
        if (lock && distance(lock.pos, target) > 85) radar.exitStt();
        if (!useTws && range < 700 && radar.getMode() !== 'stt' && seconds >= state.nextShot) {
            for (let n = 0; n < radar.getTracks().length; n++) {
                radar.cycleDesignation();
                const track = radar.designatedTrack();
                if (track && distance(track.pos, target) < 65) {
                    radar.enterStt();
                    break;
                }
            }
        }
        if (!useTws && lock && distance(lock.pos, target) < 65 && seconds >= state.nextShot) {
            const weapon = radar.getWeaponLoad('VIM-177') ? 'VIM-177' : 'VIM-90';
            radar.selectWeapon(weapon);
            const solution = radar.getLaunchEnvelope();
            if (solution?.time != null && range < 530 && radar.shoot()) {
                state.shots.push([seconds, weapon, Math.round(range)]);
                state.support = target.id;
                state.nextShot = seconds + Math.max(12, solution.time + 2);
            }
        }
        if (radar.rwrReceiver.getRwrSignals().some(s => s.isLocked || s.missile) && seconds >= state.decoy) {
            radar.activateJammer();
            p.deployDecoy();
            state.decoy = seconds + 10;
        }
    } else if (radar.getMode() === 'stt') radar.exitStt();

    const speed = p.getSpeed() / (slow ? 3 : 1);
    if (Math.abs(speed - p.getCurrentSpeed()) > .001) p.controller.stepThrottle(speed > p.getCurrentSpeed() ? 1 : -1);
    const error = Phaser.Math.Angle.WrapDegrees(bearing(p, goal) - p.angle);
    p.controller.turn = Phaser.Math.Clamp(error / 4, -1, 1) * playerShipSettings.TURN_SPEED;
}

export async function flyCampaign({ seeds = [55], difficulties = ['regular', 'rookie', 'veteran'],
    levels = [1, 2, 3], report = console.log } = {}) {
    const { game } = window;
    // Use one monotonic clock across loading, flying and scene shutdown.
    let now = performance.now();
    function step(frames) {
        for (let i = 0; i < frames; i++) game.step(now += 1000 / 60, 1000 / 60);
    }
    const awake = game.loop.running;
    const random = Math.random;
    const rng = Phaser.Math.RND.state();
    const results = [];
    game.loop.sleep();
    const render = game.scene.render;
    game.scene.render = () => {};
    function stop() {
        for (const scene of game.scene.getScenes(true)) game.scene.stop(scene.scene.key);
        step(2);
    }
    try {
        for (const seed of seeds) for (const difficulty of difficulties) for (const level of levels) {
            stop();
            const key = 'Level' + level;
            const dice = new Phaser.Math.RandomDataGenerator([String(seed)]);
            Math.random = () => dice.frac();
            Phaser.Math.RND.sow([String(seed)]);
            game.scene.start(key, { difficulty, layoutSeed: seed });
            const scene = game.scene.getScene(key);
            for (let i = 0; i < 2400 && (!game.scene.isActive(key) || !scene.player?.active); i++) {
                await new Promise(resolve => setTimeout(resolve, 12));
                step(1);
            }
            if (!scene.player?.active) throw Error(key + ' missing');
            // Skip waiting on real-time voice clips while the simulation runs faster than real time.
            scene.startup.audio.playMessage = () => false;
            const state = { level, difficulty, seed, shots: [], nextShot: 0, decoy: 0 };
            const original = scene.failMission;
            const updateHud = scene.updateMissionHud;
            const updateFade = scene.updateVisibilityFade;
            const flightReport = scene.showFlightReport;
            const recordResult = scene.recordSessionResult;
            // Do not write automated scores, unlocks or adaptive difficulty.
            scene.showFlightReport = scene.recordSessionResult = () => {};
            scene.failMission = function(reason, ...args) {
                state.reason = reason;
                return original.call(this, reason, ...args);
            };
            const player = scene.player;
            const ui = player.radar.getInterfaceRenderer();
            if (ui) ui.update = () => {};
            scene.updateMissionHud = () => {};
            scene.updateVisibilityFade = () => {};
            try {
                for (let tick = 0; tick < 9000 && !scene.outcome; tick++) {
                    state.seconds = tick / 10;
                    state.end = [Math.round(player.x), Math.round(player.y)];
                    fly(scene, level, state, state.seconds);
                    step(6);
                    if (tick % 100 === 0) await new Promise(resolve => setTimeout(resolve, 0));
                }
                if (state.contact !== undefined) state.engagementSeconds = Math.round(state.seconds - state.contact);
                state.outcome = scene.outcome ?? 'timeout';
                state.status = scene.missionStatus();
                state.enemies = scene.hostiles.filter(s => !scene.pickets.includes(s)).map(s => s.active && s.body ?
                    [Math.round(s.x), Math.round(s.y)] : null);
                delete state.support;
                delete state.nextShot;
                delete state.decoy;
                if (!scene.player) state.reason ??= 'player lost';
                results.push(state);
                report(state);
            } finally {
                scene.failMission = original;
                scene.updateMissionHud = updateHud;
                scene.updateVisibilityFade = updateFade;
                scene.showFlightReport = flightReport;
                scene.recordSessionResult = recordResult;
            }
        }
        return results;
    } finally {
        Math.random = random;
        Phaser.Math.RND.state(rng);
        stop();
        game.scene.start('StartMenu');
        game.scene.render = render;
        if (awake) game.loop.wake();
    }
}
