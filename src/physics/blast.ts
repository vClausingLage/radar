import { fragSettings } from "../settings";
import type { Missile } from "../entities/missiles";
import type { Ship } from "../entities/ship";
import { MISSILE_BOOST_PHASE_MAX_AGE } from "../radar/data/radarGameSettings";
import { Ray } from "./ray";

// What a fragmentation warhead does when a scenario flies with damage on
// (Game.fragDamage()). A fragment shell thins out with distance, so the harm
// falls off linearly from the hull's skin to BLAST_RADIUS_PX. Distances are to
// the Matter body itself, as every other geometry question is.

export function isFragmentation(missile: Missile): boolean {
    return missile.missileWarhead === "fragmentation";
}

// Share of a hull's integrity a detonation this far (px) off its skin costs.
export function blastDamage(distancePx: number): number {
    return fragSettings.BLAST_MAX_DAMAGE * Math.max(0, 1 - distancePx / fragSettings.BLAST_RADIUS_PX);
}

// The proximity fuze: armed once the boost is over, it fires when the round has
// been inside the fuze distance of a hull and the distance starts to open - the
// closest approach, which is where fragments do most. It senses any hull but the
// launcher's: a fuze has no idea whose ship it is passing.
export class ProximityFuze {
    private readonly ray = new Ray();
    private readonly closest = new WeakMap<Missile, Map<number, number>>();

    shouldFire(missile: Missile, ships: readonly Ship[]): boolean {
        if (!isFragmentation(missile) || missile.missileAge < MISSILE_BOOST_PHASE_MAX_AGE) return false;
        const seen = this.closest.get(missile) ?? new Map<number, number>();
        this.closest.set(missile, seen);
        let fire = false;
        for (const ship of ships) {
            if (ship === missile.owner) continue;
            const reach = fragSettings.FUZE_RANGE_PX + ship.getCircle().radius;
            if (Math.hypot(ship.x - missile.x, ship.y - missile.y) > reach) continue;
            const distance = this.ray.distanceToBody(ship, missile);
            const previous = seen.get(ship.id) ?? Infinity;
            if (distance <= fragSettings.FUZE_RANGE_PX && distance > previous) fire = true;
            seen.set(ship.id, distance);
        }
        return fire;
    }
}
