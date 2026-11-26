import { AudioPlayer } from './audioPlayer';

// The player's own "Fox" call on missile launch — brevity code for what just
// left the rail: Fox One for semi-active radar homing (VIM-177), Fox Two for
// infrared (VIM-90), Fox Three for active radar homing (VIM-220). Reuses the callsign clip ("Flatspin
// 1-1") shared with the Level 1 GCI comms and the digit words already
// recorded for RadarVoice.
const FOX_DIGIT: Record<string, string> = {
    'VIM-177': 'one',
    'VIM-90': 'two',
    'VIM-220': 'three',
};

export class MissileCallout {
    constructor(private readonly audio: AudioPlayer) {}

    announceFired(weaponType: string): void {
        const digit = FOX_DIGIT[weaponType];
        if (!digit) return;
        this.audio.playMessage(['plr-flatspin', 'one', 'one', 'plr-fox', digit]);
    }

    // The motor died with the round still short of anything: "missile
    // burnout". A clip that is not recorded is skipped by the AudioPlayer, so
    // the HUD line is the whole callout until it is.
    announceLost(): void {
        this.audio.playMessage(['plr-missile-burnout']);
    }

    // The STT lock broke with a VIM-177 still flying: it is a bullet now,
    // holding its last heading with nothing lighting the target.
    announceBallistic(): void {
        this.audio.playMessage(['plr-lock-lost', 'plr-ballistic']);
    }
}
