import Phaser from "phaser";

// Why a missile's flight ended without reaching anything.
export type MissileLostReason = 'expired' | 'energy';

// One line of the engineering console: which subsystem spoke, what it decided,
// in the numbers it decided on.
export type EngineeringEvent = {
    at: number;          // scene ms
    source: 'receiver' | 'tracker' | 'antenna' | 'jammer' | 'weapon';
    text: string;
};

export class RadarEventEmitter {
    private emitter: Phaser.Events.EventEmitter = new Phaser.Events.EventEmitter();

    // A weapon actually left the rail (not just a trigger pull) — carries the
    // fired weapon type so a listener (the player's own radio voice) can key
    // the matching Fox call. `aim` is where the track it was launched on put
    // the target; null for a round that rode no track (a VIM-90, a route shot).
    emitMissileFired(weaponType: string, aim: { x: number; y: number } | null): void {
        this.emitter.emit('missile-fired', weaponType, aim);
    }

    // A round of ours ended its flight in empty space, and where.
    emitMissileLost(weaponType: string, reason: MissileLostReason, pos: { x: number; y: number }): void {
        this.emitter.emit('missile-lost', weaponType, reason, pos);
    }

    // The lock broke with a semi-active round still riding it: nothing lights
    // the target any more and the missile holds its last heading.
    emitSarhBallistic(weaponType: string): void {
        this.emitter.emit('sarh-ballistic', weaponType);
    }

    // A budget worth narrating. Build the text only behind hasListener(): the
    // signal path runs per ray, and every AI radar has an emitter nobody hears.
    emitEngineering(event: EngineeringEvent): void {
        this.emitter.emit('engineering', event);
    }

    hasListener(event: string): boolean {
        return this.emitter.listenerCount(event) > 0;
    }

    on(event: string, callback: (...args: unknown[]) => void): void {
        this.emitter.on(event, callback);
    }

    off(event: string, callback: (...args: unknown[]) => void): void {
        this.emitter.off(event, callback);
    }
}
