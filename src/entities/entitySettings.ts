// BURN_TIME is full-thrust seconds. FLIGHT_TIME caps drift after launch.
// TURN_SPEED is the maximum heading change in degrees per second.
export const missileSettings = {
    "VIM-177": {
        SPEED: .6,
        TURN_SPEED: 40,
        BURN_TIME: 6,
        FLIGHT_TIME: 19
    },
    // Infrared, short range, fire-and-forget (Fox Two). Fast and agile with a
    // short burn: its seeker, not its motor, is what limits the shot.
    // At 0.65 px/step and 50 deg/s the VIM-90 has a turn
    // radius of ~45 px.
    "VIM-90": {
        SPEED: .65,
        TURN_SPEED: 50,
        BURN_TIME: 4,
        FLIGHT_TIME: 11,
    },
    "VIM-220": {
        SPEED: .5,
        TURN_SPEED: 46,
        BURN_TIME: 6,
        FLIGHT_TIME: 20,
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
