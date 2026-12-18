import Phaser from 'phaser';
import { missileSettings } from '../entities/entitySettings';
import { PHYSICS_FPS } from '../radar/data/radarGameSettings';
import type { RwrContact } from '../radar/systems/modules/rwr';
import type { Difficulty } from './pilot';

// The receiver keeps old symbols on screen for seconds. A guiding beam
// normally paints every tick. Don't start a new turn on an old symbol.
const FRESH_MS = 350;
const seeker = missileSettings['VIM-220'];
const NOMINAL_RUN_MS = 1000 * seeker.ACTIVE_RADAR_ACTIVATION_RANGE / (seeker.SPEED * PHYSICS_FPS);
const BREAK_LEAD_MS = 3000;
const WEAVE_DEG = 25;
const BREAK_DEG = 75;

// One pilot's open-space response. Only warning-receiver reports and own
// heading enter the plan. The ship controller still flies every turn.
export class MissileDefense {
    private contact: RwrContact | null = null;
    private started = 0;
    private tracking = false;
    private side = 0;
    private breaking = false;

    // Prefer a locked active seeker to an illuminator. Stay with the same
    // emitter among peers so a salvo cannot flip the command every frame.
    observe(signals: readonly RwrContact[], now: number): RwrContact | null {
        // Keep the clock through a brief dropout, but give no command
        // while the only current report is a search sweep.
        if (this.contact && now - this.contact.lastSeenAt > FRESH_MS) this.contact = null;
        let best: RwrContact | null = null;
        for (const c of signals) {
            if (!c.isLocked || now - c.lastSeenAt > FRESH_MS) continue;
            if (c.missile !== '22' && c.missile !== '7') continue;
            if (!best || (c.missile === '22' && best.missile === '7')
                || (c.missile === best.missile && c.key === this.contact?.key)) best = c;
        }
        if (best && (best.key !== this.contact?.key || best.missile !== this.contact.missile)) {
            this.started = best.lastSeenAt;
            this.side = 0;
            this.breaking = false;
        }
        this.tracking = best !== null;
        if (best) this.contact = best;
        return best;
    }

    heading(now: number, nose: number, preferredSide: number, difficulty: Difficulty): number | null {
        const cue = this.contact;
        if (!this.tracking || !cue || difficulty === 'rookie') return null;
        const away = cue.bearingDeg + 180;
        const offset = Phaser.Math.Angle.WrapDegrees(nose - away);
        // Keep an existing turn away from the threat. On the centreline
        // use the pilot's chosen side, including its memory of past breaks.
        if (!this.side) {
            this.side = Math.abs(offset) < 3 || Math.abs(offset) > 177 ? preferredSide : Math.sign(offset);
        }

        // Only a '22' is the missile itself. Its first lock starts a rough
        // clock, never a range measurement. Commit once, even as the bearing
        // swings. If still nose-on, keep turning away through the nearer beam.
        if (!this.breaking && cue.missile === '22' && now - this.started >= NOMINAL_RUN_MS - BREAK_LEAD_MS) {
            this.breaking = true;
            if (Math.abs(offset) > 60) this.side = Math.sign(offset);
            else this.side = Math.abs(offset) < 3 ? -this.side : -Math.sign(offset);
        }
        if (this.breaking) return away + this.side * BREAK_DEG;

        // Reverse across the outbound heading only after the hull actually
        // reaches a shoulder. Cover or a slow turn can delay that indefinitely.
        if (difficulty === 'veteran' && Math.abs(offset - this.side * WEAVE_DEG) < 2) {
            this.side *= -1;
        }
        return away + this.side * WEAVE_DEG;
    }
}
