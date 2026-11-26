import Game from './game';

// Free-play theatre 1 - BLIND. No terrain, no gas, IFF on: the radar picture is
// the whole fight, so what is being practised is tracking skill - who sees
// first, who is still searching when the other is already locked. A grinder
// that works its tracks, a hunter that shoots early, and an armed hauler whose
// hull is seen from further off than either: detection range is geometry, and
// the first echo on the scope is not the first threat.
export default class Blind extends Game {
    constructor() {
        super('Blind');
    }

    protected buildScenario(): void {
        this.targets.push(
            this.add.target({ x: 900, y: 700, direction: 90, speed: .1, type: 'cruiser', ...this.escalate('grinder') }),
            this.add.target({ x: 1900, y: 1000, direction: 135, speed: .1, type: 'cruiser', archetype: 'hunter' }),
            // An armed hauler, its flank to the player: the biggest echo in the
            // theatre and so the first on the scope, long before the ships that
            // matter. It is slow and turns like a freighter, and it shoots.
            this.add.target({ x: 1400, y: 1500, direction: 0, speed: .06, type: 'cruiser', hull: 'cargo', archetype: 'grinder' }),
        );
    }

    protected hasObjective(): boolean {
        return true;
    }

    protected briefingMessage(): string {
        return 'BLIND. Open space: no rock, no gas, nothing to hide behind - the radar picture is the whole fight. Two hostile cruisers, a grinder and a hunter, and an armed hauler whose big hull shows first. LESSON: tracking. The first echo is not always the first threat. Find them before they find you (watch the RWR), lock, and shoot inside your missile\'s reach. I interrogates a track.';
    }
}
