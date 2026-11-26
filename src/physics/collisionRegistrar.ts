import Phaser from "phaser";
import { PlayerShip, Target } from "../entities/ship";
import { Asteroid } from "../entities/asteroid";
import { Structure } from "../entities/structure";
import { PhysicsRenderer } from "./renderer/physicsRenderer";
import { assessTouchdown, touchdownSpeed } from "./landing";
import { blastDamage, isFragmentation, ProximityFuze } from "./blast";
import { Ray } from "./ray";
import { fragSettings, landingSettings } from "../settings";
import type { Missile } from "../entities/missiles";

export type CollisionDependencies = {
  scene: Phaser.Scene;
  player: PlayerShip;
  physicsRenderer: PhysicsRenderer;
  destroyPlayer: () => void;
  // The player has set down on ground by the book (see physics/landing.ts).
  onPlayerLanded: () => void;
  // Fragmentation warheads chip hulls instead of killing on contact.
  fragDamage: boolean;
  // The ships a blast can reach, asked when one goes off.
  ships: () => (PlayerShip | Target)[];
  // A blast or a hit has cost the player's hull something, short of its loss.
  onPlayerDamaged: () => void;
};

type CollisionGameObject = PlayerShip | Target | Missile | Phaser.GameObjects.GameObject;

export class CollisionRegistrar {
  private readonly fuze = new ProximityFuze();
  private readonly ray = new Ray();

  constructor(private readonly deps: CollisionDependencies) {}

  register(): void {
    const { scene } = this.deps;

    // Matter physics uses event-based collision detection
    scene.matter.world.on('collisionstart', (event: Phaser.Physics.Matter.Events.CollisionStartEvent) => {
      const pairs = event.pairs;
      const destroyedThisEvent = new Set<PlayerShip | Target>();
      const destroyedMissilesThisEvent = new Set<Missile>();

      const destroyShipOnce = (ship: PlayerShip | Target): void => {
        if (destroyedThisEvent.has(ship)) return;
        destroyedThisEvent.add(ship);
        this.handleShipDestruction(ship);
      };

      const destroyMissileOnce = (missile: Missile): void => {
        if (destroyedMissilesThisEvent.has(missile)) return;
        if (!missile.active || !missile.scene) return;
        destroyedMissilesThisEvent.add(missile);
        missile.destroy();
      };

      // A fragmentation round that is spent here goes off here: what is near
      // it takes the blast, and a hull it struck the direct hit instead.
      const missileMeetsTerrain = (missile: Missile): void => {
        const blast = this.canBlast(missile) && !destroyedMissilesThisEvent.has(missile);
        const at = { x: missile.x, y: missile.y };
        destroyMissileOnce(missile);
        if (blast) this.blastAt(at, destroyShipOnce);
      };
      const missileMeetsShip = (missile: Missile, ship: PlayerShip | Target): void => {
        if (!this.canBlast(missile)) {
          destroyMissileOnce(missile);
          destroyShipOnce(ship);
          return;
        }
        // One round, one warhead, however many contact pairs it made.
        if (destroyedMissilesThisEvent.has(missile)) return;
        const at = { x: missile.x, y: missile.y };
        destroyMissileOnce(missile);
        const direct = ship instanceof Target && ship.hull === 'cargo'
          ? fragSettings.CARGO_DIRECT_HIT_DAMAGE : fragSettings.DIRECT_HIT_DAMAGE;
        this.damage(ship, direct, destroyShipOnce);
        this.blastAt(at, destroyShipOnce, ship);
      };

      pairs.forEach((pair) => {
        const bodyA = pair.bodyA;
        const bodyB = pair.bodyB;
        const gameObjectA = bodyA.gameObject as CollisionGameObject | undefined;
        const gameObjectB = bodyB.gameObject as CollisionGameObject | undefined;

        if (!gameObjectA || !gameObjectB) return;

        // Ship-Terrain contact: a landing, a crash, or a bump — see
        // shipMeetsTerrain().
        if (this.isShip(gameObjectA) && this.isTerrain(gameObjectB)) {
          this.shipMeetsTerrain(gameObjectA, gameObjectB, destroyShipOnce);
        } else if (this.isTerrain(gameObjectA) && this.isShip(gameObjectB)) {
          this.shipMeetsTerrain(gameObjectB, gameObjectA, destroyShipOnce);
        }

        // Ship-Ship collision
        else if (this.isShip(gameObjectA) && this.isShip(gameObjectB)) {
          destroyShipOnce(gameObjectA as PlayerShip | Target);
          destroyShipOnce(gameObjectB as PlayerShip | Target);
        }

        // Missile-Terrain collision. Ground is below flight level — a missile
        // passes over a pad (and is not lost the instant it leaves a ship
        // parked on one); only rocks and towers stop it.
        else if (this.isMissile(gameObjectA) && this.isObstacle(gameObjectB)) {
          missileMeetsTerrain(gameObjectA as Missile);
        } else if (this.isObstacle(gameObjectA) && this.isMissile(gameObjectB)) {
          missileMeetsTerrain(gameObjectB as Missile);
        }

        // Missile-Ship collision
        else if (this.isMissile(gameObjectA) && this.isShip(gameObjectB)) {
          const missile = gameObjectA as Missile;
          const ship = gameObjectB as PlayerShip | Target;
          // Skip collision if the ship is the missile's owner
          if (missile.owner !== ship) {
            missileMeetsShip(missile, ship);
          }
        } else if (this.isShip(gameObjectA) && this.isMissile(gameObjectB)) {
          const missile = gameObjectB as Missile;
          const ship = gameObjectA as PlayerShip | Target;
          // Skip collision if the ship is the missile's owner
          if (missile.owner !== ship) {
            missileMeetsShip(missile, ship);
          }
        }
      });
    });
  }

  // Once per simulation tick: set off the rounds that have just passed their
  // closest approach to a hull.
  updateFuzes(missiles: Iterable<Missile>): void {
    if (!this.deps.fragDamage) return;
    for (const missile of [...missiles]) {
      if (!missile.active || !missile.body) continue;
      const ships = this.deps.ships().filter(ship => ship.active && ship.body);
      if (!this.fuze.shouldFire(missile, ships)) continue;
      const at = { x: missile.x, y: missile.y };
      missile.destroy();
      this.blastAt(at, ship => this.handleShipDestruction(ship));
    }
  }

  private canBlast(missile: Missile): boolean {
    return this.deps.fragDamage && isFragmentation(missile);
  }

  // The fragment shell: every hull inside its radius pays by distance, whoever
  // fired it. `struck` has already paid for the direct hit.
  private blastAt(
    at: { x: number; y: number },
    destroyShip: (ship: PlayerShip | Target) => void,
    struck?: PlayerShip | Target,
  ): void {
    this.deps.physicsRenderer.spawnExplosion(at.x, at.y);
    for (const ship of this.deps.ships()) {
      if (ship === struck || !ship.active || !ship.body) continue;
      const share = blastDamage(this.ray.distanceToBody(ship, at));
      if (share > 0) this.damage(ship, share, destroyShip);
    }
  }

  private damage(ship: PlayerShip | Target, share: number, destroyShip: (ship: PlayerShip | Target) => void): void {
    if (ship.takeDamage(share)) destroyShip(ship);
    else if (ship === this.deps.player) this.deps.onPlayerDamaged();
  }

  private isShip(obj: unknown): obj is PlayerShip | Target {
    return obj instanceof PlayerShip || obj instanceof Target;
  }

  private isTerrain(obj: unknown): obj is Asteroid | Structure {
    return obj instanceof Asteroid || obj instanceof Structure;
  }

  // Ground a ship can set down on, as opposed to something it can only hit.
  private isGround(obj: unknown): obj is Structure {
    return obj instanceof Structure && !obj.obstacle;
  }

  private isObstacle(obj: unknown): obj is Asteroid | Structure {
    return this.isTerrain(obj) && !this.isGround(obj);
  }

  // What a hull meeting terrain means, by the landing rules in
  // physics/landing.ts. Ground: a slow, tail-first arrival is a landing,
  // anything else a crash. An obstacle: fatal at speed, at a crawl the hull
  // just fetches up against it. Only the player lands by hand — AI traffic
  // sets down by its route script (CampaignLevel.landShip) and otherwise never
  // reaches the ground, so its ground contacts are left alone.
  private shipMeetsTerrain(
    ship: PlayerShip | Target,
    terrain: Asteroid | Structure,
    destroyShipOnce: (ship: PlayerShip | Target) => void,
  ): void {
    if (this.isGround(terrain)) {
      if (ship !== this.deps.player) return;
      if (assessTouchdown(ship) === 'landed') this.deps.onPlayerLanded();
      else destroyShipOnce(ship);
      return;
    }
    if (touchdownSpeed(ship) > landingSettings.MAX_TOUCHDOWN_SPEED) destroyShipOnce(ship);
    else ship.setCurrentSpeed(0);
  }

  private isMissile(obj: unknown): obj is Missile {
    if (!obj || typeof obj !== 'object') return false;
    const maybeWithTexture = obj as { texture?: { key?: string } };
    return maybeWithTexture.texture?.key === 'missile';
  }

  private handleShipDestruction(ship: PlayerShip | Target): void {
    // Skip if this ship has already been destroyed or detached from the scene.
    if (!ship.active || !ship.scene) {
      return;
    }

    this.deps.physicsRenderer.spawnExplosion(ship.x, ship.y);

    if (ship === this.deps.player) {
      this.deps.destroyPlayer();
      return;
    }

    ship.setActive(false);
    ship.destroy();
  }
}
