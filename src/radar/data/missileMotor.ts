import { missileSettings } from '../../entities/entitySettings';
import {
    MISSILE_BOOST_PHASE_MAX_AGE, PHYSICS_FPS, MISSILE_MAX_TURN_SURCHARGE,
} from './radarGameSettings';

// Speeds are fractions of rated speed. In space the motor only fires to
// accelerate or manoeuvre. A separate flight clock limits free drift.
const LAUNCH_SPEED = 0.6;
const BOOST_ACCELERATION = (1 - LAUNCH_SPEED) / MISSILE_BOOST_PHASE_MAX_AGE;
// Once up to speed the motor can only recover 12% of top speed per second.
// Reversals then compete with time spent recovering from the previous turn.
const RECOVERY = 0.12;
// Make sustained corrections matter while keeping near-zero jitter cheap.
const TURN_EXPONENT = 1.3;
const TURN_DRAG = 0.4; // per second at full turn, proportional to current speed
export const MIN_GUIDED_SPEED = 0.3;

function profile(settings: typeof missileSettings[keyof typeof missileSettings]) {
    const { SPEED: speed, BURN_TIME: burnTime, TURN_SPEED: turnSpeed, FLIGHT_TIME: lifetime } = settings;
    const boostLoss = (1 - LAUNCH_SPEED) * MISSILE_BOOST_PHASE_MAX_AGE / 2;
    return { speed, burnTime, turnSpeed, lifetime, range: speed * PHYSICS_FPS * (lifetime - boostLoss) };
}

export const MISSILE_FLIGHT = {
    'VIM-177': profile(missileSettings['VIM-177']),
    'VIM-220': profile(missileSettings['VIM-220']),
    'VIM-90': profile(missileSettings['VIM-90']),
};

export class MissileMotor {
    speed = LAUNCH_SPEED;
    turnBurnSeconds = 0;
    firing = true;
    private boosting = true;

    constructor(public fuel: number) {}

    // Advance the same motor in live guidance and in launch predictions.
    // Charge for actual thrust only, including partial recovery at top speed.
    advance(seconds: number, turn: number, limit: number): void {
        if (seconds <= 0) return;
        const fraction = limit > 0 ? Math.min(1, Math.abs(turn) / limit) : 0;
        const load = fraction ** TURN_EXPONENT;
        const drag = TURN_DRAG * load;
        const acceleration = this.boosting ? BOOST_ACCELERATION : RECOVERY;
        // Integrate speed' = thrust - drag * speed for a constant command.
        // A slow missile loses less speed in a tight turn. The same step
        // works for both the 60 Hz simulation and the coarser HUD predictor.
        const span = drag > 0 ? -Math.expm1(-drag * seconds) / drag : seconds;
        const thrustRate = Math.min(acceleration, (1 - this.speed) / span + drag * this.speed);
        const thrust = seconds * thrustRate / acceleration;
        const steering = seconds * MISSILE_MAX_TURN_SURCHARGE * load;
        const demand = thrust + steering;
        const powered = demand > 0 ? Math.min(1, this.fuel / demand) : 0;
        this.turnBurnSeconds += powered * steering;
        this.fuel = Math.max(0, this.fuel - demand);
        this.firing = demand * powered > 1e-8;
        this.speed = Math.min(1, this.speed + (thrustRate * powered - drag * this.speed) * span);
        if (this.speed >= 1 - 1e-9) this.boosting = false;
    }
}
