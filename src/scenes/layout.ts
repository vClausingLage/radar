import type Phaser from 'phaser';
import type { Vector2, WorldSize } from '../types';
import type { Difficulty } from '../controller/pilot';

// The first cruiser is in the forward sweep. Tighten the second approach
// with difficulty while keeping both outside the initial display radius.
export function skirmishStarts(difficulty: Difficulty) {
    const flankY = { rookie: 1120, regular: 1400, veteran: 1660 }[difficulty];
    return {
        freighter: { x: 1200, y: 700 },
        lead: { x: 1710, y: 1530 },
        flank: { x: 990, y: flankY },
        crossing: { x: 2300, y: 2300 },
    };
}

// Draw from a scene-local stream so AI decisions and rendering cannot
// change the next rock. Keep a clear initial approach up the middle.
export function skirmishRocks(
    rng: Phaser.Math.RandomDataGenerator, world: WorldSize,
    player: Vector2, ships: readonly Vector2[],
) {
    const rocks: { position: Vector2; bodyRadius: number; direction: number; speed: number; angle: number }[] = [];
    // Two bands per quadrant prevent a cluster at one edge. Each region
    // gets a limited number of tries even on unusually small maps.
    for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 2; col++) {
            // Keep one slow rock within reach for a starboard break.
            const cover = row === 3 && col === 1;
            for (let attempt = 0; attempt < 64; attempt++) {
                const x = cover ? rng.between(player.x + 300, player.x + 400) : rng.between(col * world.width / 2 + 150, (col + 1) * world.width / 2 - 150);
                const y = cover ? rng.between(player.y - 430, player.y - 340) : rng.between(row * world.height / 4 + 150, (row + 1) * world.height / 4 - 150);
                const bodyRadius = rng.between(55, 90);
                if (Math.abs(x - player.x) < 110 + bodyRadius || Math.hypot(x - player.x, y - player.y) < 400) continue;
                if (ships.some(s => Math.hypot(x - s.x, y - s.y) < bodyRadius + 150)) continue;
                if (rocks.some(r => Math.hypot(x - r.position.x, y - r.position.y) < r.bodyRadius + bodyRadius + 100)) continue;
                rocks.push({ position: { x, y }, bodyRadius, direction: rng.between(0, 359),
                    angle: rng.between(0, 359), speed: rng.realInRange(0.02, cover ? 0.04 : 0.12) });
                break;
            }
        }
    }
    return rocks;
}
