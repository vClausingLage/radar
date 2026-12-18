import Game from './game';

// How much the receiver's false-alarm rate is turned up over the standard
// detector threshold (Radar.setFalseAlarmFactor): enough that a sweep or two
// in every few paints a contact nothing is behind.
const FALSE_ALARM_FACTOR = 25;

// Free-play theatre 4 - PHANTOM. The receiver is noisy: ghost tracks form out
// of thermal noise, and one friendly hauler crosses the approach. A ghost has no
// range-rate and no history, a hull does; a friendly answers IFF. Shooting
// either is counted - a ghost shot is a wasted round, a friendly kill is a
// fratricide, and both go on the post-flight report.
export default class Phantom extends Game {
    constructor() {
        super('Phantom');
    }

    protected buildScenario(): void {
        this.player?.radar.setFalseAlarmFactor(FALSE_ALARM_FACTOR);
        this.targets.push(
            this.add.target({
                x: this.layout.between(1720, 1780), y: 1590, direction: 180, speed: .06,
                type: 'cargo', side: 'friendly', route: [{ x: 400, y: 1590 }],
            }),
            this.add.target({ x: 1370, y: 1220, direction: 79, speed: .1, type: 'cruiser', ...this.escalate('gambler') }),
        );
    }

    protected hasObjective(): boolean {
        return true;
    }

    protected briefingMessage(): string {
        return 'PHANTOM. The receiver is noisy: contacts appear out of nothing, and one hauler out there is yours. LESSON: do not shoot what you have not checked. Hold a track a few sweeps to see whether it moves like a hull, press I to ask it who it is. A shot at a ghost, or at the friendly, goes on your report.';
    }
}
