import Game from './game';
import { Vector2 } from '../types';

// A wall of gas across the world with one opening - the Door - the hunter is
// waiting beyond. Two bands, y = DOOR_Y, the gap between their rounded ends.
const DOOR_Y = 1250;
const BAND_WEST: { from: Vector2; to: Vector2 } = { from: { x: 0, y: DOOR_Y }, to: { x: 1000, y: DOOR_Y } };
const BAND_EAST: { from: Vector2; to: Vector2 } = { from: { x: 1500, y: DOOR_Y }, to: { x: 2500, y: DOOR_Y } };

// Free-play theatre 3 - THE DOOR. A gas band the radar cannot see through
// well (it eats the round trip, so the far side is dark), and a Compact
// interceptor on the other side flown as a stalker: silent, cold throttle, so
// its heat is small and its radar says nothing. Nothing warns the player; the
// hunter is found by flying the Door, or by an IRST that looks through the gap.
export default class TheDoor extends Game {
    constructor() {
        super('TheDoor');
    }

    protected buildTerrain(): void {
        for (const band of [BAND_WEST, BAND_EAST]) {
            this.gasClouds.push(this.add.gasCloud({ from: band.from, to: band.to, spreadMs: 0 }));
        }
    }

    protected buildScenario(): void {
        this.targets.push(
            this.add.target({ x: 1250, y: 450, direction: 90, speed: .05, type: 'cruiser', hull: 'interceptor', archetype: 'stalker' }),
        );
        // Once the campaign is flown a second hunter works the west side of the band.
        const second = this.escalate();
        if (second.hull) {
            this.targets.push(this.add.target({ x: 450, y: 500, direction: 90, speed: .08, type: 'cruiser', ...second }));
        }
    }

    protected hasObjective(): boolean {
        return true;
    }

    protected briefingMessage(): string {
        return 'THE DOOR. A gas band crosses the map with one opening. An interceptor stalker waits beyond it: silent, cold, nothing on the RWR until it has chosen to shoot. LESSON: gas. It soaks up the radar\'s round trip and the IRST\'s heat alike, so cross at the Door or stand off and wait for it to come to you.';
    }
}
