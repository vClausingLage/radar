import Phaser from 'phaser';
import { Flight } from '../controller/flight';
import { formationSettings } from '../settings';
import type { Archetype } from '../controller/pilot';
import type { HullType } from './shipFactory';
import type { PlayerShip } from './ship';

/* eslint-disable @typescript-eslint/no-namespace */

// A two-ship element of cruisers. `x`/`y` is the lead; the wing is placed on
// its station, `wingSide` of the lead (+1 right, -1 left).
export type FlightParams = {
  x: number;
  y: number;
  direction: number;
  speed: number;
  wingSide?: 1 | -1;
  // Doctrine and airframe of both members (see TargetParams).
  archetype?: Archetype;
  hull?: HullType;
};

// A friendly AI wingman for the player (J.2). The player is the lead and is
// already in the scene; the wing is placed on its station and put on the net
// with it. `speed` is the wing's own cruise speed (what it flies when it is
// level with the lead), as for any member.
export type EscortParams = {
  player: PlayerShip;
  speed: number;
  wingSide?: 1 | -1;
  archetype?: Archetype;
  hull?: HullType;
};

declare global {
  namespace Phaser.GameObjects {
    interface GameObjectFactory {
      flight(params: FlightParams): Flight;
      escort(params: EscortParams): Flight<PlayerShip>;
    }
  }
}

export const createFlightFactory = () => {
  Phaser.GameObjects.GameObjectFactory.register('flight', function(
    this: Phaser.GameObjects.GameObjectFactory,
    params: FlightParams
  ) {
    const wingSide = params.wingSide ?? 1;
    const lead = this.target({
      x: params.x,
      y: params.y,
      direction: params.direction,
      speed: params.speed,
      type: 'cruiser',
      archetype: params.archetype,
      hull: params.hull,
    });

    // Start the wing on its station so the flight spawns already in formation.
    const headingRad = Phaser.Math.DegToRad(params.direction);
    const fx = Math.cos(headingRad);
    const fy = Math.sin(headingRad);
    const wing = this.target({
      x: params.x - fy * wingSide * formationSettings.SPACING_PX - fx * formationSettings.TRAIL_PX,
      y: params.y + fx * wingSide * formationSettings.SPACING_PX - fy * formationSettings.TRAIL_PX,
      direction: params.direction,
      speed: params.speed,
      type: 'cruiser',
      archetype: params.archetype,
      hull: params.hull,
    });

    const flight = new Flight({ lead, wing, wingSide });
    // Both terminals join the one net; the wiring lives here, not in the
    // ships, like every other attachment (radar renderers, controllers).
    lead.radar.setDatalink(flight.datalink);
    wing.radar.setDatalink(flight.datalink);
    lead.controller?.joinFlight(flight, 'lead');
    wing.controller?.joinFlight(flight, 'wing');
    return flight;
  });

  // The link is wired here, and only here: a scene that never calls escort()
  // leaves the player's radar without a datalink, exactly as it always was.
  Phaser.GameObjects.GameObjectFactory.register('escort', function(
    this: Phaser.GameObjects.GameObjectFactory,
    params: EscortParams
  ) {
    const { player } = params;
    const wingSide = params.wingSide ?? 1;
    const headingRad = Phaser.Math.DegToRad(player.angle);
    const fx = Math.cos(headingRad);
    const fy = Math.sin(headingRad);
    // Friendly: the wing's side sets its transponder code (the enemy's radar
    // gets no answer from it, the player's does).
    const wing = this.target({
      x: player.x - fy * wingSide * formationSettings.SPACING_PX - fx * formationSettings.TRAIL_PX,
      y: player.y + fx * wingSide * formationSettings.SPACING_PX - fy * formationSettings.TRAIL_PX,
      direction: player.angle,
      speed: params.speed,
      type: 'cruiser',
      side: 'friendly',
      archetype: params.archetype,
      hull: params.hull,
    });

    const flight = new Flight<PlayerShip>({ lead: player, wing, wingSide, humanLead: true });
    // Both terminals on one net: the wing's PPLI tags the player's tracks
    // friendly, the player's PPLI keeps the wing off its own radar's targets
    // and its missiles off the player. The player's radar also puts its tracks
    // on the link, so the wing is cued by what the player sees.
    player.radar.setDatalink(flight.datalink);
    wing.radar.setDatalink(flight.datalink);
    wing.controller?.joinFlight(flight, 'wing');
    return flight;
  });
};
