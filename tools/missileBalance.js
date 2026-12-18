// Run with node tools/missileBalance.js. Deterministic, ideal sensor inputs.
// Keep this independent of the HUD's coarse stepping so it also checks the HUD.
import { createServer } from 'vite';

const server = await createServer({
    configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
});
const load = path => server.ssrLoadModule('/src/' + path + '.ts');
const { MissileMotor, MISSILE_FLIGHT, MIN_GUIDED_SPEED } = await load('radar/data/missileMotor');
const { PHYSICS_FPS: fps, MISSILE_BOOST_PHASE_MAX_AGE: boost, IR_PN_NAVIGATION_CONSTANT: gain } =
    await load('radar/data/radarGameSettings');
const { missileSettings } = await load('entities/entitySettings');
const { targetShipSettings } = await load('settings');
const { viableShot } = await load('radar/systems/modules/launchEnvelope');
await server.close();

const rad = Math.PI / 180;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (x, max) => Math.min(max, Math.max(-max, x));
const targetTurn = targetShipSettings.TURN_RATE_CRUISER * rad;
const activation = missileSettings['VIM-220'].ACTIVE_RADAR_ACTIVATION_RANGE;

function simulate({ weapon, distance, aspect, offset, maneuver }, motor) {
    const flight = MISSILE_FLIGHT[weapon];
    const limit = flight.turnSpeed * rad / fps;
    let x = distance, y = 0, heading = offset * rad, course = aspect * rad;
    let lastLos = 0, active = false, side = 1;
    for (let frame = 0; frame < flight.lifetime * fps; frame++) {
        const t = frame / fps;
        // Scripted paths relative to the original outbound direction. The
        // late break is a stress case timed from nominal straight travel.
        if (maneuver !== 'steady') {
            let goal = 0;
            if (maneuver === 'weave') {
                if (Math.abs(course - side * 25 * rad) < 2 * rad) side *= -1;
                goal = side * 25 * rad;
            } else if (maneuver === 'late' && t >= distance / (fps * flight.speed) - 3) {
                goal = -75 * rad;
            }
            course += clamp(wrap(goal - course), targetTurn);
        }
        const vx = 0.1 * Math.cos(course), vy = 0.1 * Math.sin(course);
        const los = Math.atan2(y, x);
        let turn = 0;
        if (t >= boost) {
            if (weapon === 'VIM-90') {
                turn = gain * wrap(los - lastLos);
            } else {
                if (x * x + y * y <= activation * activation) active = true;
                const cross = (vy * Math.cos(los) - vx * Math.sin(los)) / (flight.speed * motor.speed);
                const lead = (weapon === 'VIM-220' && !active) || Math.abs(cross) >= 1 ? 0 : Math.asin(cross);
                turn = wrap(los + lead - heading);
            }
        }
        lastLos = los;
        turn = clamp(turn, limit);
        heading += turn;
        motor.advance(1 / fps, turn, limit);
        if (motor.speed <= MIN_GUIDED_SPEED) return false;
        x += vx - flight.speed * motor.speed * Math.cos(heading);
        y += vy - flight.speed * motor.speed * Math.sin(heading);
        if (x * x + y * y <= 1) return true;
    }
    return false;
}

// Reserve the second grid for checking balance on different geometry.
const validation = process.argv.includes('--validation');
const ranges = validation ? [0.4, 0.6, 0.72, 0.76, 0.82, 0.87, 0.92, 0.98] : [0.35, 0.55, 0.7, 0.8, 0.85, 0.9, 0.95, 1];
const aspects = validation ? [45, 135, -135, -45] : [0, 90, 180, -90];
const offsets = validation ? [-5, -15, -25, -30] : [0, 10, 20, 30];
const cases = [];
for (const [weapon, flight] of Object.entries(MISSILE_FLIGHT)) {
    for (const fraction of ranges) {
        for (const aspect of aspects) {
            for (const offset of offsets) {
                for (const maneuver of ['steady', 'escape', 'weave', 'late']) {
                    cases.push({ weapon, fraction, distance: flight.range * fraction, aspect, offset, maneuver });
                }
            }
        }
    }
}

function report() {
    const rows = cases.map(c => {
        const motor = new MissileMotor(MISSILE_FLIGHT[c.weapon].burnTime);
        const hit = simulate(c, motor);
        return { ...c, hit, dry: motor.fuel < 1e-6, spent: motor.turnBurnSeconds };
    });
    function summary(group) {
        const hits = group.filter(r => r.hit);
        return {
            shots: group.length, hits: hits.length, dry: group.filter(r => r.dry).length,
            steering: (group.reduce((sum, r) => sum + r.spent, 0) / group.length).toFixed(3),
        };
    }
    const stats = { all: summary(rows) };
    for (const key of ['weapon', 'maneuver', 'fraction', 'offset', 'aspect']) {
        for (const value of new Set(rows.map(r => r[key]))) {
            stats[key + ' ' + value] = summary(rows.filter(r => r[key] === value));
        }
    }
    console.log('Ideal tracking, 1 px intercept. Dry counts empty motors including hits. Steering is mean fuel seconds.');
    console.table(stats);
    return rows;
}
const current = report();

const steady = current.filter(c => c.maneuver === 'steady');
const disagree = steady.filter(c => viableShot(c.weapon, { x: 0, y: 0 }, c.offset,
    { pos: { x: c.distance, y: 0 }, speed: 0.1, dir: c.aspect }, 1, false) !== c.hit);
console.log('Steady shot disagreements with AI estimate:', disagree.length, '/', steady.length);
if (disagree.length) console.table(disagree);
