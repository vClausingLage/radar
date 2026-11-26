// Passive emitter location, the direction-finding half of a warning suite.
//
// One RWR bearing is a line with no range on it. Bearings to the same emitter
// from two places are two lines, and they cross where it is: the longer the
// baseline flown across the line of sight, the wider they cross and the better
// the fix. Bearings taken while flying straight down the line all lie on top of
// one another, however many there are - which is why a pilot who wants a range
// has to turn across the bearing and fly sideways.
//
// What it cannot know: whether the emitter moved meanwhile. The lines are
// crossed as if it stood still, the standard first cut of bearings-only
// ranging, so an emitter moving against the baseline plots short and one moving
// with it plots long, or not at all. A fix is a place to look, not a solution
// to shoot on.

import { RWR_BEARING_ACCURACY_DEG } from '../../data/radarGameSettings';

const settings = {
  // ms: at most one bearing per this, so a burst of frames inside one beam pass
  // is one observation, and the age past which a bearing is too old to cross.
  SAMPLE_MS: 1000,
  WINDOW_MS: 60000,
  // deg: the bearing must have swung this far. Twice what the receiver can
  // resolve, below which the crossing is inside the measurement's own error.
  MIN_SPREAD_DEG: 2 * RWR_BEARING_ACCURACY_DEG,
};

export type EmitterFix = {
  pos: { x: number; y: number };
  // How far the bearing swung over the baseline (deg): the quality of the fix.
  spreadDeg: number;
};

type Bearing = { x: number; y: number; deg: number; at: number };

export class EmitterLocator {
  private key: string | null = null;
  private bearings: Bearing[] = [];

  // A bearing to the emitter `key`, heard from `from` at `now` (scene ms).
  // Another emitter starts a new plot: crossing two ships' bearings would put a
  // third one where neither is.
  observe(key: string, from: { x: number; y: number }, bearingDeg: number, now: number): void {
    if (key !== this.key) {
      this.key = key;
      this.bearings = [];
    }
    this.bearings = this.bearings.filter(b => now - b.at <= settings.WINDOW_MS);
    const last = this.bearings[this.bearings.length - 1];
    if (last && now - last.at < settings.SAMPLE_MS) return;
    this.bearings.push({ x: from.x, y: from.y, deg: bearingDeg, at: now });
  }

  // Where the bearings cross, or null while the baseline is too short, the
  // crossing lies behind the latest bearing or it is further out than the
  // emitter could have been heard from (`maxRangePx`, the one-way horizon).
  // Least squares: the point with the smallest summed squared distance to all
  // the lines.
  fix(maxRangePx: number, now: number): EmitterFix | null {
    const heard = this.bearings.filter(b => now - b.at <= settings.WINDOW_MS);
    if (heard.length < 3) return null;
    const ref = heard[0].deg;
    const swings = heard.map(b => ((b.deg - ref + 540) % 360 + 360) % 360 - 180);
    const spreadDeg = Math.max(...swings) - Math.min(...swings);
    if (spreadDeg < settings.MIN_SPREAD_DEG) return null;

    // Each line contributes its normal n: (n n^T) p = (n n^T) o.
    let a = 0, b = 0, d = 0, u = 0, v = 0;
    for (const line of heard) {
      const rad = line.deg * Math.PI / 180;
      const nx = -Math.sin(rad);
      const ny = Math.cos(rad);
      const along = nx * line.x + ny * line.y;
      a += nx * nx; b += nx * ny; d += ny * ny;
      u += nx * along; v += ny * along;
    }
    const det = a * d - b * b;
    if (Math.abs(det) < 1e-9) return null;
    const pos = { x: (d * u - b * v) / det, y: (a * v - b * u) / det };

    const latest = heard[heard.length - 1];
    const rad = latest.deg * Math.PI / 180;
    const ahead = (pos.x - latest.x) * Math.cos(rad) + (pos.y - latest.y) * Math.sin(rad);
    return ahead > 0 && ahead <= maxRangePx ? { pos, spreadDeg } : null;
  }
}
