import Phaser from "phaser";
import { Mode } from "../../data/types";
import {
    ANTENNA_AZIMUTH_DEG_BY_MODE,
    ANTENNA_SLEW_RATE_DEG_PER_SEC,
    ANTENNA_SWEEP_STEP_DEG,
} from "../../data/radarGameSettings";

// Mechanically scanned beam: a single reflector that physically points
// wherever it is looking. Each frame it advances the beam one step across
// the azimuth and reports { direction, sweepComplete }; while tracking (STT)
// it drives toward a commanded bearing at a finite servo slew rate, lagging
// a target whose bearing rate beats it — that lag is what lets a target
// out-turn a lock. A gimbal lets it point anywhere inside its mechanical
// limits at full gain, which is the property PhasedArrayAntenna below does
// not share.
export class Antenna {
    private angleOffset: number = 0;
    private dwells: number[] = [];

    // A maintained contact buys one extra pulse as the dish crosses its
    // bearing. Keep the underlying search grid intact, including both edges.
    scheduleDwells(bearings: number[]): void {
        this.dwells = bearings.slice();
    }

    private step: number = ANTENNA_SWEEP_STEP_DEG;
    private sweepDirection: 1 | -1 = 1;
    // Where the dish is actually pointing while tracking (STT), as an absolute
    // bearing. Null until the antenna is designated onto a track.
    protected trackDirection: number | null = null;
    // Last direction this antenna actually reported, from either update() or
    // trackTo(). Kept so scanAngleDeg() — meaningless for a mechanical dish,
    // always 0 — has something to measure against for the antenna that
    // actually answers it, without every caller having to track it itself.
    protected lastDirection: number = 0;
    // How far the dish trailed its command at the end of the last trackTo(),
    // and whether the servo was at its slew limit to get there. The dish's
    // truth, read by whoever narrates a lock; nothing in the sim depends on it.
    protected servoLagDeg: number = 0;
    protected servoSaturated: boolean = false;

    update(mode: Mode, shipDirection: number): { direction: number; sweepComplete: boolean } {
        // Dome: a fixed dish spinning continuously through a full circle, rather
        // than a cone wiping back and forth. The beam advances one step and wraps
        // at 360°, completing a sweep once per revolution.
        if (mode === 'dome') {
            this.angleOffset += this.step;
            let sweepComplete = false;
            if (this.angleOffset >= 360) {
                this.angleOffset -= 360;
                sweepComplete = true;
            }
            this.lastDirection = shipDirection + this.angleOffset;
            return { direction: this.lastDirection, sweepComplete };
        }

        let sweepComplete = false;
        const halfAzimuth = this.getAzimuth(mode) / 2;

        if (this.angleOffset < -halfAzimuth || this.angleOffset > halfAzimuth) {
            // Narrowing the sector should reverse at the near stop, never
            // teleport the beam to the opposite side.
            this.angleOffset = Math.sign(this.angleOffset) * halfAzimuth;
            this.sweepDirection = this.angleOffset > 0 ? -1 : 1;
        }

        if (mode === 'tws' && this.dwells.length) {
            let nearest = -1;
            let advance = this.step;
            for (let i = 0; i < this.dwells.length; i++) {
                const offset = Phaser.Math.Angle.WrapDegrees(this.dwells[i] - shipDirection);
                const gap = (offset - this.angleOffset) * this.sweepDirection;
                if (Math.abs(offset) <= halfAzimuth && gap >= 0 && gap <= advance) {
                    advance = gap;
                    nearest = i;
                }
            }
            if (nearest >= 0) {
                this.lastDirection = this.dwells.splice(nearest, 1)[0];
                return { direction: this.lastDirection, sweepComplete: false };
            }
        }

        this.angleOffset += this.step * this.sweepDirection;

        if (this.angleOffset >= halfAzimuth) {
            this.angleOffset = halfAzimuth;
            this.sweepDirection = -1;
            sweepComplete = true;
        } else if (this.angleOffset <= -halfAzimuth) {
            this.angleOffset = -halfAzimuth;
            this.sweepDirection = 1;
            sweepComplete = true;
        }

        if (sweepComplete) this.dwells.length = 0;
        this.lastDirection = shipDirection + this.angleOffset;
        return { direction: this.lastDirection, sweepComplete };
    }

    // STT: drive the dish toward a commanded bearing at the servo's maximum
    // slew rate and return where it actually ended up. The command is where the
    // tracking computer thinks the target is; the return value is where the
    // beam is really pointing. The two diverge whenever the target's bearing
    // rate exceeds ANTENNA_SLEW_RATE_DEG_PER_SEC — that lag is what lets a
    // target out-turn a lock instead of being followed omnisciently.
    //
    // The first call after designation snaps the dish onto the commanded
    // bearing: acquisition slews from the search position before track starts.
    trackTo(commandedDirection: number, deltaMs: number): number {
        if (this.trackDirection === null) {
            this.trackDirection = commandedDirection;
            this.lastDirection = this.trackDirection;
            this.servoLagDeg = 0;
            this.servoSaturated = false;
            return this.trackDirection;
        }

        const maxStep = ANTENNA_SLEW_RATE_DEG_PER_SEC * (deltaMs / 1000);
        const error = Phaser.Math.Angle.WrapDegrees(commandedDirection - this.trackDirection);
        const step = Phaser.Math.Clamp(error, -maxStep, maxStep);
        this.servoSaturated = Math.abs(error) > maxStep;
        this.servoLagDeg = Math.abs(error - step);

        this.trackDirection = Phaser.Math.Angle.WrapDegrees(this.trackDirection + step);
        this.lastDirection = this.trackDirection;
        return this.trackDirection;
    }

    // Release the dish from track, so the next designation re-acquires.
    resetTracking(): void {
        this.trackDirection = null;
        this.servoLagDeg = 0;
        this.servoSaturated = false;
    }

    // Degrees the dish trailed the commanded bearing after the last trackTo():
    // the part of the command the servo could not cover in one step. Beyond
    // half the tracking beamwidth the target is leaving the beam.
    trackLagDeg(): number {
        return this.servoLagDeg;
    }

    // True while the last trackTo() was clamped to the slew rate: the target's
    // bearing rate beat ANTENNA_SLEW_RATE_DEG_PER_SEC. Always false for an
    // array, which has no servo to saturate.
    isServoSaturated(): boolean {
        return this.servoSaturated;
    }

    public getAzimuth(mode: Mode): number {
        return ANTENNA_AZIMUTH_DEG_BY_MODE[mode];
    }

    // How far the beam is currently steered off this antenna's own boresight
    // (the ship's nose) — the scan angle a phased array's gain and beamwidth
    // degrade with (scanLossFactor in data/signalPath.ts). A mechanical dish
    // physically points wherever it is tracking and pays nothing for this, so
    // the base class always reports 0; see PhasedArrayAntenna for the antenna
    // that actually answers it.
    scanAngleDeg(_shipDirection: number): number {
        return 0;
    }
}

// A fixed electronically-scanned array: no reflector to move, so no servo lag
// at all — trackTo snaps to the commanded bearing every single frame, which
// is the real reason a lock on this antenna cannot be out-turned the way a
// mechanical dish's can be (Radar's antenna field takes either behind the
// same interface; nothing in the current scenarios constructs this one yet —
// it is infrastructure for a future hull, per the realism roadmap's phased
// array item).
//
// The trade is on the other side: beam energy is steered by phase across a
// flat face, not by physically pointing the face at the target, so gain and
// beamwidth degrade the further the beam scans from the array's own
// boresight. A lock held at the edge of the gimbal is measurably weaker on
// this antenna — beaten by closing range, not by turning — where the same
// lock on a mechanical dish is exactly as strong at the edge as at the
// centre.
export class PhasedArrayAntenna extends Antenna {
    trackTo(commandedDirection: number, _deltaMs: number): number {
        this.trackDirection = Phaser.Math.Angle.WrapDegrees(commandedDirection);
        this.lastDirection = this.trackDirection;
        return this.trackDirection;
    }

    scanAngleDeg(shipDirection: number): number {
        return Math.abs(Phaser.Math.Angle.WrapDegrees(this.lastDirection - shipDirection));
    }
}
