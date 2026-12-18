import Phaser from 'phaser';
import { decoySettings, PHYSICS_FPS } from '../radar/data/radarGameSettings';

export const CHAFF_DEPLOYED = 'chaff-deployed';

// The same moving volume feeds the renderer, ship radars and seekers.
export class ChaffCloud extends Phaser.Geom.Circle {
  density = 1;
}

export class Decoy {
  private readonly visual: Phaser.GameObjects.Image;
  private readonly createdAt: number;
  private readonly cloud = new ChaffCloud();
  private readonly vx: number;
  private readonly vy: number;

  constructor(scene: Phaser.Scene, private readonly x: number, private readonly y: number,
              velocity: { x: number; y: number }) {
    this.createdAt = scene.time.now;
    const drift = decoySettings.DRIFT_FRACTION * PHYSICS_FPS / 1000;
    this.vx = velocity.x * drift;
    this.vy = velocity.y * drift;
    this.visual = scene.add.image(x, y, 'chaff');
    this.update(this.createdAt);
  }

  getCircle(): ChaffCloud { return this.cloud; }

  isExpired(now: number): boolean {
    return now - this.createdAt >= decoySettings.LIFETIME_MS;
  }

  update(now: number): void {
    const age = Math.max(0, now - this.createdAt);
    const { RADIUS, BLOOM_MS, DENSE_MS, LIFETIME_MS, FINAL_RADIUS_FACTOR } = decoySettings;
    const bloom = Math.min(1, age / BLOOM_MS);
    const dispersion = Phaser.Math.Clamp((age - DENSE_MS) / (LIFETIME_MS - DENSE_MS), 0, 1);
    const radius = RADIUS * (0.5 + 0.5 * bloom + (FINAL_RADIUS_FACTOR - 1) * dispersion);
    this.cloud.setTo(this.x + this.vx * age, this.y + this.vy * age, radius);
    this.cloud.density = 1 - dispersion;
    this.visual.setPosition(this.cloud.x, this.cloud.y)
      .setDisplaySize(radius * 2, radius * 2).setAlpha(0.75 * this.cloud.density);
  }

  destroy(): void {
    this.cloud.density = 0;
    this.visual.destroy();
  }
}
