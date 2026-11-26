export const missileSettings = {
    "VIM-177": {
        SPEED: .6,
        TURN_SPEED: 0.7,
        BURN_TIME: 14
    },
    // Infrared, short range, fire-and-forget (Fox Two). Fast and agile with a
    // short burn: its seeker, not its motor, is what limits the shot.
    // TURN_SPEED here is a hard turn-rate limit in deg/s on what proportional
    // navigation commands (MissileGuidance.guideInfrared), not the blend
    // factor the radar missiles steer by. 0.65 px/step at 50 deg/s is a turn
    // radius of ~45 px.
    "VIM-90": {
        SPEED: .65,
        TURN_SPEED: 50,
        BURN_TIME: 8,
    },
    "VIM-220": {
        SPEED: .5,
        TURN_SPEED: 0.8,
        BURN_TIME: 15,
        // The onboard seeker comes online when this close (px) to its target,
        // rather than after a fixed time.
        ACTIVE_RADAR_ACTIVATION_RANGE: 250,
        ACTIVE_RADAR_RANGE: 250,
        ACTIVE_RADAR_AZIMUTH: 30
    }
}

// The interceptor's weapons: a lean rack of radar missiles and two heat
// seekers for the silent shot (the VIM-90 needs no emission to fire, so the
// target's RWR hears nothing). Own constant: it is a hull's loadout, not the
// cruiser's.
export const interceptorSettings = {
    LOADOUT: {
        'VIM-177': { load: 2, active: true },
        'VIM-220': { load: 2, active: false },
        'VIM-90': { load: 2, active: false },
    },
};
