import Phaser from "phaser";
import { PlayerShip } from "../entities/ship";
import { ANTENNA_AZIMUTH_DEG_BY_MODE } from "../radar/data/radarGameSettings";
import { cameraSettings } from "../settings";

// Points along the ring's arc sampled for the cone's bounding box.
const ARC_SAMPLES = 9;

// The player's view onto the world: follows the ship like an offset
// (decentred) PPI. A fighter's search volume is all in front of it, so a
// display centred on ownship wastes the half behind; real sets move ownship
// toward the trailing edge (B-scope, offset PPI) and spend the screen where
// the antenna looks. Here the camera is pushed along the nose only as far as
// it takes to keep the drawn cone on screen, so a tall monitor still sees the
// ship centred and only a short one gets the lead.
export class CameraRig {
    private readonly camera: Phaser.Cameras.Scene2D.Camera;
    // Smoothed camera centre relative to the ship (world px).
    private lead = new Phaser.Math.Vector2(0, 0);

    constructor(params: { scene: Phaser.Scene; ship: PlayerShip; bounds: { width: number; height: number } }) {
        this.camera = params.scene.cameras.main;
        this.camera.setBounds(0, 0, params.bounds.width, params.bounds.height);
        this.camera.startFollow(params.ship);
        this.camera.setZoom(this.fittedZoom(params.ship.radar.getDisplayRange()));
        // Start already leading, so the first frame does not swing in.
        this.lead = this.wantedLead(params.ship);
        this.apply();
    }

    // Once per frame, with the frame's sim tick count so the swing takes the
    // same time at 60 Hz and 144 Hz.
    update(ship: PlayerShip, simTicks: number): void {
        if (simTicks === 0) return;
        const wanted = this.wantedLead(ship);
        const keep = Math.pow(1 - cameraSettings.LEAD_LERP, simTicks);
        this.lead.set(
            wanted.x + (this.lead.x - wanted.x) * keep,
            wanted.y + (this.lead.y - wanted.y) * keep,
        );
        this.apply();
    }

    // The zoom at which ring + margin ahead and the minimum behind fit along
    // the canvas's shorter side. The game canvas is sized once at load
    // (Scale.FIT), so a later window resize scales the picture, not the world
    // shown, and this need not be recomputed.
    private fittedZoom(range: number): number {
        const span = range + cameraSettings.RING_MARGIN_PX + cameraSettings.MIN_BEHIND_PX;
        const shortSide = Math.min(this.camera.width, this.camera.height);
        return Phaser.Math.Clamp(shortSide / span, cameraSettings.MIN_ZOOM, cameraSettings.MAX_ZOOM);
    }

    // Where the camera centre should sit relative to the ship: per axis, the
    // smallest shift that brings the cone's box on screen, never so far that
    // the ship comes closer than MIN_BEHIND_PX to the trailing edge. The box
    // is the widest search cone (RWS) whatever the mode, so switching
    // RWS/TWS/STT/EMCON does not jog the view.
    private wantedLead(ship: PlayerShip): Phaser.Math.Vector2 {
        const reach = ship.radar.getDisplayRange() + cameraSettings.RING_MARGIN_PX;
        const halfAz = ANTENNA_AZIMUTH_DEG_BY_MODE.rws / 2;
        const nose = ship.getDirection();
        let minX = 0, maxX = 0, minY = 0, maxY = 0;
        for (let i = 0; i < ARC_SAMPLES; i++) {
            const rad = Phaser.Math.DegToRad(nose - halfAz + (2 * halfAz * i) / (ARC_SAMPLES - 1));
            const x = Math.cos(rad) * reach;
            const y = Math.sin(rad) * reach;
            minX = Math.min(minX, x); maxX = Math.max(maxX, x);
            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
        const halfW = this.camera.width / this.camera.zoom / 2;
        const halfH = this.camera.height / this.camera.zoom / 2;
        return new Phaser.Math.Vector2(
            CameraRig.axisLead(minX, maxX, halfW),
            CameraRig.axisLead(minY, maxY, halfH),
        );
    }

    // One axis: the box [lo, hi] (lo <= 0 <= hi, ship at 0) must lie inside
    // [c - half, c + half]. Take the c nearest 0 that does it; if the box is
    // wider than the screen, show the far (leading) end. Then keep the ship
    // MIN_BEHIND_PX off the edge.
    private static axisLead(lo: number, hi: number, half: number): number {
        const fromHi = hi - half;
        const fromLo = lo + half;
        let c: number;
        if (fromHi <= fromLo) c = Phaser.Math.Clamp(0, fromHi, fromLo);
        else c = Math.abs(hi) >= Math.abs(lo) ? fromHi : fromLo;
        const limit = Math.max(0, half - cameraSettings.MIN_BEHIND_PX);
        return Phaser.Math.Clamp(c, -limit, limit);
    }

    // Phaser centres a following camera on target - followOffset.
    private apply(): void {
        this.camera.setFollowOffset(-this.lead.x, -this.lead.y);
    }
}
