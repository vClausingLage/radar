import Phaser from 'phaser';
import { PlayerShip, Side, Target } from './ship';
import type { HullType } from './ship';
import { PhasedArrayAntenna } from '../radar/systems/modules/antenna';
import { interceptorSettings } from './entitySettings';
import { Vector2 } from '../types';
import { Radar } from '../radar/systems/radar';
import { InterfaceRenderer } from '../radar/renderer/interfaceRenderer';
import { RadarRenderer } from '../radar/renderer/radarRenderer';
import { TerrainRenderer } from '../radar/renderer/terrainRenderer';
import { ReceiverVideoRenderer } from '../radar/renderer/receiverVideoRenderer';
import { EngineeringConsole } from '../radar/renderer/engineeringConsole';
import { Irst } from '../radar/systems/modules/irst';
import { AiUnitController, UnitActivity } from '../controller/aiUnitController';
import { PlayerController } from '../controller/playerController';
import type { Archetype, Difficulty } from '../controller/pilot';
import { targetShipSettings } from '../settings';

/* eslint-disable @typescript-eslint/no-namespace */

// `activity` tags whether the unit is under way ('active', the default) or a
// stationary emplacement ('inactive') that holds position and heading while its
// radar, jammer and weapons keep working. `side` defaults to hostile. `route`
// hands a cargo ship a fixed itinerary — a flight from A to B with a
// destination — instead of the endless loop it otherwise flies.
export type TargetParams = {
  x: number;
  y: number;
  direction: number;
  speed: number;
  type: 'cruiser' | 'cargo';
  activity?: UnitActivity;
  side?: Side;
  route?: Vector2[];
  // Doctrine of the pilot (controller/pilot.ts); unset, the controller draws one.
  archetype?: Archetype;
  // The airframe. 'cruiser' and 'cargo' follow `type`; 'interceptor' is a
  // fighter that behaves as a cruiser with its own outline, array and heat head.
  // A 'cruiser' with a 'cargo' hull is an armed hauler: warship doctrine and
  // weapons in a big body that turns like the freighter it is.
  hull?: HullType;
};

export type { HullType };

declare global {
  namespace Phaser.GameObjects {
    interface GameObjectFactory {
      playerShip(params: { x: number; y: number; direction: number; speed: number }): PlayerShip;
      target(params: TargetParams): Target;
    }
  }
}

export const createPlayerShipFactory = () => {
  Phaser.GameObjects.GameObjectFactory.register('playerShip', function(
    this: Phaser.GameObjects.GameObjectFactory,
    params: { x: number; y: number; direction: number; speed: number }
  ) {
    const ship = new PlayerShip({
      scene: this.scene,
      ...params,
      radar: new Radar({
        scene: this.scene,
      }),
    });
    // Display scale is wiring, so it lives here rather than in the entity:
    // after the constructor's fitBodyToOutline, body and picture scale together.
    ship.setScale(0.7);
    const controller = new PlayerController(this.scene, ship);
    ship.controller = controller;
    if (!ship.body) throw new Error('Ship body is undefined');
    const playerMissileNoCollideGroup = this.scene.matter.world.nextGroup(true);
    ship.setMissileNoCollideGroup(playerMissileNoCollideGroup);
    // Matter physics doesn't use onCollide flag like Arcade
    ship.radar.attachTo(ship);
    ship.radar.start();
    // The player's ship carries an IRST beside the radar. AI ships have none
    // yet: nothing in their doctrine would look at it.
    ship.radar.fitIrst(new Irst());

    // Only the player's radar renders; target radars track silently.
    const radarRenderer = new RadarRenderer();
    radarRenderer.setScene(this.scene);
    ship.radar.setRadarRenderer(radarRenderer);
    // Ground-mapping display for terrain returns (player-only, like above).
    ship.radar.setTerrainRenderer(new TerrainRenderer());
    // Receiver video ring: the raw echo and jamming power around the ship,
    // before the detector has judged it (player-only, like above).
    ship.radar.setReceiverVideoRenderer(new ReceiverVideoRenderer(this.scene));
    // Engineering console (G, off by default): the budgets behind the picture.
    new EngineeringConsole(this.scene, ship.radar);

    const interfaceRenderer = new InterfaceRenderer(this.scene, ship);
    interfaceRenderer.createInterface(ship);
    ship.radar.setInterfaceRenderer(interfaceRenderer);

    ship.addToDisplayList();
    ship.addToUpdateList();
    return ship;
  });

  Phaser.GameObjects.GameObjectFactory.register('target', function(
    this: Phaser.GameObjects.GameObjectFactory,
    params: TargetParams
  ) {
    const interceptor = params.hull === 'interceptor';
    const target = new Target({
      scene: this.scene,
      ...params,
      radar: new Radar({
        scene: this.scene,
        // A fixed electronically scanned array: no servo for the player to
        // out-turn, at the price of scan loss at the edge of its gimbal.
        antenna: interceptor ? new PhasedArrayAntenna() : undefined,
      }),
      shipType: params.type,
      hull: params.hull,
      side: params.side,
    });
    // Display scale is wiring (see the player factory above).
    target.setScale(0.4);
    if (!target.body) throw new Error('Target body is undefined');
    const targetMissileNoCollideGroup = this.scene.matter.world.nextGroup(true);
    target.setMissileNoCollideGroup(targetMissileNoCollideGroup);
    target.addToDisplayList();
    target.addToUpdateList();
    // A hauler flies a navigation set, and an RWR can tell. An armed hauler
    // (type 'cruiser' on a cargo hull) carries a fighter's and sounds like one.
    if (params.type === 'cargo') target.radar.setEmitterSignature('transport-radar');
    const controller = new AiUnitController({
      scene: this.scene,
      ship: target,
      turnRate: target.hull === 'cargo' ? targetShipSettings.TURN_RATE_CARGO : targetShipSettings.TURN_RATE_CRUISER,
      radar: target.radar,
      activity: params.activity ?? 'active',
      archetype: params.archetype,
      // Read structurally, as worldSize() is: the factory knows no scene class.
      difficulty: (this.scene as Phaser.Scene & { difficulty?: Difficulty }).difficulty,
    });
    controller.setReactionBias((this.scene as Phaser.Scene & { reactionBias?: () => number }).reactionBias?.() ?? 1);
    if (params.route) {
      controller.setRoute(params.route);
    }
    target.controller = controller;
    target.radar.setLoadout(interceptor ? interceptorSettings.LOADOUT : targetShipSettings.LOADOUT);
    // The heat head that arms the VIM-90's silent shot. Passive, and idle
    // unless the radar is put in IRST mode, so it costs the others nothing.
    if (interceptor) target.radar.fitIrst(new Irst());
    target.radar.attachTo(target);
    target.radar.start();
    // An AI set runs its IFF by itself: it asks on a cadence and will not
    // release on a track that answered friendly.
    target.radar.setIffAutonomous(true);
    return target;
  });
};