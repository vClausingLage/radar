import { targetShipSettings } from '../../../settings';
import { MISSILE_FLIGHT, MIN_GUIDED_SPEED, MissileMotor } from '../../data/missileMotor';
import { missileSettings } from '../../../entities/entitySettings';
import type { Vector2 } from '../../../types';
import type { Track } from '../../data/track';
import {
    IR_PN_NAVIGATION_CONSTANT, MISSILE_BOOST_PHASE_MAX_AGE, PHYSICS_FPS,
} from '../../data/radarGameSettings';

export type Weapon = keyof typeof MISSILE_FLIGHT;
export type LaunchEnvelope = {
    trackId: number;
    bearing: number; // world radians
    range: number;   // outer launch distance along this bearing, px
    noEscapeRange: number | null; // px, limited to the steady-course envelope
    insideNoEscape: boolean; // both simulations intercept at the current distance
    time: number | null; // seconds to intercept for the actual shot
};

const RAD = Math.PI / 180;
const STEP = 1 / 8;
// Tracks have no throttle or hull data. Allow at least typical combat cruise
// speed, even when a contact is holding position or throttled back.
const ESCAPE_CRUISE_PX_PER_FRAME = 0.1;
const ESCAPE_TURN = targetShipSettings.TURN_RATE_CRUISER * PHYSICS_FPS * RAD * STEP;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// Kinematics only. Assume continuous support and
// immediate terminal acquisition. Never consult the real hull or seeker.
function trajectory(
    weapon: Weapon, origin: Vector2, headingDeg: number, track: Track, framesPerUpdate: number,
) {
    const dx = track.pos.x - origin.x;
    const dy = track.pos.y - origin.y;
    const distance = Math.hypot(dx, dy);
    const flight = MISSILE_FLIGHT[weapon];
    const speed = flight.speed * PHYSICS_FPS;
    const targetSpeed = track.speed * PHYSICS_FPS / framesPerUpdate;
    if (!distance || !Number.isFinite(targetSpeed) || targetSpeed >= speed) return null;

    // Work in coordinates with the launch bearing along +x.
    const bearing = Math.atan2(dy, dx);
    const course = wrap(track.dir * RAD - bearing);
    const steadyX = targetSpeed * Math.cos(course);
    const steadyY = targetSpeed * Math.sin(course);
    const escapeSpeed = Math.max(targetSpeed, ESCAPE_CRUISE_PX_PER_FRAME * PHYSICS_FPS);
    // Turn toward the outbound launch radial by the shortest arc. Head-on,
    // break away from the missile's initial lateral motion. A stopped
    // contact has no measured course, so allow an immediate outbound run.
    const headOn = Math.abs(course) > Math.PI - 1e-8;
    const escapeCourse = !targetSpeed ? 0 : headOn
        ? (wrap(headingDeg * RAD - bearing) > 0 ? -Math.PI : Math.PI) : course;
    const limit = flight.turnSpeed * RAD * STEP;
    const activation = missileSettings['VIM-220'].ACTIVE_RADAR_ACTIVATION_RANGE;

    function intercept(range: number, escaping: boolean): number | null {
        let x = range, y = 0;
        let heading = headingDeg * RAD - bearing;
        let lastLos = 0;
        let vx = escaping ? escapeSpeed : steadyX;
        let vy = escaping ? 0 : steadyY;
        let remainingTurn = escaping ? Math.abs(escapeCourse) : 0;
        const motor = new MissileMotor(flight.burnTime);
        for (let t = 0; t < flight.lifetime; t += STEP) {
            const initialSpeed = speed * motor.speed;
            if (remainingTurn > 0) {
                const step = Math.min(remainingTurn, ESCAPE_TURN);
                const midCourse = Math.sign(escapeCourse) * (remainingTurn - step / 2);
                vx = escapeSpeed * Math.cos(midCourse);
                vy = escapeSpeed * Math.sin(midCourse);
                remainingTurn -= step;
            } else if (escaping) {
                vx = escapeSpeed;
                vy = 0;
            }
            const los = Math.atan2(y, x);
            let turn = 0;
            if (t >= MISSILE_BOOST_PHASE_MAX_AGE) {
                let command: number;
                if (weapon === 'VIM-90') {
                    command = IR_PN_NAVIGATION_CONSTANT * wrap(los - lastLos);
                } else {
                    // The 220 pursues until activation. Lead cancels the
                    // target's velocity perpendicular to the line of sight.
                    const pursuit = weapon === 'VIM-220' && x * x + y * y > activation * activation;
                    const lateral = vy * Math.cos(los) - vx * Math.sin(los);
                    const lead = pursuit || Math.abs(lateral) >= initialSpeed ? 0 : Math.asin(lateral / initialSpeed);
                    command = wrap(los + lead - heading);
                }
                turn = Math.max(-limit, Math.min(limit, command));
            }
            lastLos = los;
            const dt = Math.min(STEP, flight.lifetime - t);
            motor.advance(dt, turn, limit);
            if (motor.speed <= MIN_GUIDED_SPEED) return null;
            const meanSpeed = (initialSpeed + speed * motor.speed) / 2;
            const mid = heading + turn * dt / (2 * STEP);
            const ux = vx - meanSpeed * Math.cos(mid);
            const uy = vy - meanSpeed * Math.sin(mid);
            // Test closest approach within the step so a fast round cannot
            // skip the contact. Allow one pixel of integration error.
            const closest = -(x * ux + y * uy) / (ux * ux + uy * uy);
            if (closest >= 0 && closest <= dt + 1e-8 && Math.hypot(x + ux * closest, y + uy * closest) <= 1) {
                return t + closest;
            }
            x += ux * dt;
            y += uy * dt;
            heading += turn;
        }
        return null;
    }

    // At expiry even a perfect shot has only travelled flight.range.
    const lateral = steadyY * flight.lifetime;
    const ideal = Math.sqrt(Math.max(0, flight.range ** 2 - lateral ** 2)) - steadyX * flight.lifetime;
    return { intercept, bearing, distance, ideal, lifetime: flight.lifetime };
}

// AI only needs the actual shot. Skip the HUD's outer-boundary searches.
export function viableShot(
    weapon: Weapon, origin: Vector2, headingDeg: number, track: Track, framesPerUpdate: number,
    requireEscapeMargin: boolean,
): boolean {
    const shot = trajectory(weapon, origin, headingDeg, track, framesPerUpdate);
    if (!shot || shot.intercept(shot.distance, false) === null) return false;
    if (!requireEscapeMargin) return true;
    const escape = shot.intercept(shot.distance, true);
    return escape !== null && escape <= shot.lifetime * 0.9;
}

export function estimateLaunch(
    weapon: Weapon, origin: Vector2, headingDeg: number, track: Track, framesPerUpdate: number,
): LaunchEnvelope | null {
    const shot = trajectory(weapon, origin, headingDeg, track, framesPerUpdate);
    if (!shot) return null;
    const { intercept, bearing, distance, ideal } = shot;

    // Boost and turn radius can leave a blind spot at short range. Search
    // inward for a feasible shot before bisecting the outer boundary.
    function outerLimit(high: number, escaping: boolean, hitsNow: boolean): number | null {
        let low = hitsNow ? distance : 0;
        if (escaping && intercept(high, true) !== null) return high;
        const stride = (high - low) / 12;
        for (let i = 0; i < 11 && high > low; i++) {
            const trial = high - stride;
            if (intercept(trial, escaping) !== null) {
                low = trial;
                break;
            }
            high = trial;
        }
        if (!low) return null;
        while (high - low > 0.5) {
            const trial = (low + high) / 2;
            if (intercept(trial, escaping) === null) high = trial;
            else low = trial;
        }
        return low;
    }

    const time = intercept(distance, false);
    const range = outerLimit(ideal, false, time !== null);
    if (range === null) return null;
    // A close-in overshoot must never light the cue just because the
    // contact is nearer than the outer edge.
    const insideNoEscape = time !== null && intercept(distance, true) !== null;
    const noEscapeRange = outerLimit(range, true, insideNoEscape);
    return { trackId: track.id, bearing, range, time, noEscapeRange, insideNoEscape };
}
