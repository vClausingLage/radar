import Phaser from "phaser";
import { Radar } from "../radar/systems/radar";
import { AiUnitController } from "../controller/aiUnitController";
import { Vector2 } from "../types";
import { PlayerController } from "../controller/playerController";
import { createEntityId } from './entityId';
import { CHAFF_DEPLOYED, Decoy } from "./decoy";
import { decoySettings } from "../radar/data/radarGameSettings";
import { Exhaust, EXHAUST_NOZZLES, SHIP_EXHAUST } from "./exhaust";
import { fitBodyToOutline } from "../physics/bodyShape";
import { SHIP_OUTLINES } from "./spriteOutlines";
import { fragSettings } from "../settings";
import { irSignature } from "../radar/data/infraredPath";

export abstract class Ship extends Phaser.Physics.Matter.Sprite {
    public readonly id: number;
    private direction: number;
    private readonly speed: number;
    private currentSpeed: number;
    private missileNoCollideGroup?: number;
    public readonly radar: Radar;
    private readonly exhaust: Exhaust;

    constructor(params: {
        scene: Phaser.Scene;
        x: number;
        y: number;
        direction: number;
        speed: number;
        radar: Radar;
        texture?: string;
        // The body's silhouette when it is not the texture's own: a hull drawn
        // with a stand-in picture still echoes as the airframe it is.
        outline?: Vector2[];
        id?: number;
    }) {
        super(params.scene.matter.world, params.x, params.y, params.texture || 'ship');
        this.scene = params.scene;
        this.x = params.x;
        this.y = params.y;
        this.id = params.id ?? createEntityId();
        this.direction = params.direction;
        this.speed = params.speed;
        this.radar = params.radar;
        this.scene.add.existing(this);
        if (!this.body) {
            throw new Error('Body of Ship is undefined');
        }
        // The body is what the radar echoes off and what a missile or the
        // ground actually meets, so give it the hull's silhouette rather
        // than the texture's box. Must run before the friction and velocity
        // below and before the factory's setScale: setBody resets the former
        // and Phaser scales body and picture together from here on.
        fitBodyToOutline(this, params.outline ?? SHIP_OUTLINES[this.texture.key] ?? SHIP_OUTLINES.ship);
        // Remove air friction for space physics
        this.setFrictionAir(0);
        // Set velocity using Matter physics
        const velocityX = Math.cos(Phaser.Math.DegToRad(this.direction)) * this.speed;
        const velocityY = Math.sin(Phaser.Math.DegToRad(this.direction)) * this.speed;
        this.setVelocity(velocityX, velocityY);
        this.angle = this.direction;
        this.currentSpeed = this.speed;

        // Orange/yellow engine exhaust from the hull's nozzles (texture-specific).
        const nozzles = EXHAUST_NOZZLES[this.texture.key] ?? EXHAUST_NOZZLES.ship;
        this.exhaust = new Exhaust(this.scene, this, nozzles, SHIP_EXHAUST);
    }

    preUpdate(time: number, delta: number): void {
        super.preUpdate(time, delta);
        this.exhaust.update();
    }

    // Matter removes the position getters' backing body during destruction.
    // Campaign loss reporting runs on the following scene update.
    destroyedPosition?: Vector2;

    destroy(fromScene?: boolean): void {
        if (this.body && !fromScene) this.destroyedPosition = this.getPosition();
        this.exhaust?.destroy();
        super.destroy(fromScene);
    }

    // ── Engines ────────────────────────────────────────────────────────────
    // One engine per exhaust nozzle. Ships fly with all engines running; the
    // campaign's cold start shuts them down and lights them again one by one.
    getEngineCount(): number {
        return this.exhaust.nozzleCount;
    }

    setEngineRunning(index: number, running: boolean): void {
        this.exhaust.setNozzleRunning(index, running);
    }

    shutDownEngines(): void {
        for (let i = 0; i < this.getEngineCount(); i++) this.setEngineRunning(i, false);
    }

    // ── Hull integrity ─────────────────────────────────────────────────────
    // 1 = whole. Only fragmentation damage touches it, and only in a scenario
    // that flies with it on (Game.fragDamage()); otherwise a hit is a kill.
    private integrity = 1;

    getIntegrity(): number {
        return this.integrity;
    }

    // Returns whether the hull is gone.
    takeDamage(share: number): boolean {
        this.integrity = Math.max(0, this.integrity - share);
        return this.integrity <= 0;
    }

    isCrippled(): boolean {
        return this.integrity < fragSettings.CRIPPLED_BELOW;
    }

    // ── Infrared signature ─────────────────────────────────────────────────
    // How hot this hull looks from `from` (data/infraredPath.ts): a warm skin
    // from every side, plus the engines - by throttle, by how many are lit,
    // and by aspect, since the nozzles face aft. Full speed tail-on is the
    // brightest this ship gets; stopped (or cold on the pad) it is nearly
    // dark. The speed the ship was built with is its full throttle; a hull
    // built at rest that is under way counts as running flat out.
    irIntensityToward(from: { x: number; y: number }): number {
        const current = Math.abs(this.currentSpeed);
        const throttle = this.speed > 0 ? current / this.speed : (current > 0 ? 1 : 0);
        const engines = this.exhaust.nozzleCount > 0 ? this.exhaust.runningCount / this.exhaust.nozzleCount : 0;
        return irSignature({ x: this.x, y: this.y }, this.angle, throttle * engines, from);
    }

    getCircle(): Phaser.Geom.Circle {
        const radius = Math.max(this.width, this.height) / 2;
        return new Phaser.Geom.Circle(this.x, this.y, radius);
    }
    
    // The transponder: every hull carries one, answering to its side's code.
    // The player's side is 0; Target overrides this from its Side.
    get iffCode(): IffCode {
        return IFF_CODE_PLAYER_SIDE;
    }

    getSpeed(): number {
        return this.speed;
    }

    getCurrentSpeed(): number {
        return this.currentSpeed;
    }

    setCurrentSpeed(newSpeed: number): void {
        this.currentSpeed = newSpeed;
        if (!this.body) return;
        const angleRad = Phaser.Math.DegToRad(this.angle);
        this.setVelocity(
            Math.cos(angleRad) * this.currentSpeed,
            Math.sin(angleRad) * this.currentSpeed
        );
    }
    
    getDirection(): number {
        if (this.angle === undefined) {
            throw new Error('Direction of Target is undefined');
        }
        return this.angle
    }
    getPosition(): Vector2 {
        return { x: this.x, y: this.y };
    }

    setMissileNoCollideGroup(group: number): void {
        this.missileNoCollideGroup = group;
        this.setCollisionGroup(group);
    }

    getMissileNoCollideGroup(): number | undefined {
        return this.missileNoCollideGroup;
    }

    // ── Chaff / decoys ─────────────────────────────────────────────────────
    // Available to every ship (player and AI). A deployed cloud lingers and its
    // circle is lit by radar rays passing through it (Radar.reflectorsAlong) and
    // attenuates returns for both ship and missile receivers.
    private readonly decoys: Decoy[] = [];
    private remainingDecoys = decoySettings.COUNT;

    // Deploy a chaff cloud at the ship's tail, where it blooms in the hull's
    // own resolution cell (decoySettings.SPAWN_AFT_PX). No-op once depleted.
    deployDecoy(): void {
        if (this.remainingDecoys <= 0) return;
        const spawnDistance = this.getCircle().radius + decoySettings.SPAWN_AFT_PX;
        const rearDirectionRad = Phaser.Math.DegToRad(this.getDirection() + 180);
        const decoyX = this.x + Math.cos(rearDirectionRad) * spawnDistance;
        const decoyY = this.y + Math.sin(rearDirectionRad) * spawnDistance;

        const cloud = new Decoy(this.scene, decoyX, decoyY, this.body?.velocity ?? { x: 0, y: 0 });
        this.decoys.push(cloud);
        this.scene.events.emit(CHAFF_DEPLOYED, cloud);
        this.remainingDecoys--;
    }

    getRemainingDecoys(): number {
        return this.remainingDecoys;
    }

    // The scene owns the clouds after deployment, including after ship loss.
    getActiveDecoys(): Decoy[] {
        return this.decoys.filter(d => !d.isExpired(this.scene.time.now));
    }
}

export class PlayerShip extends Ship {
    public controller?: PlayerController;

    constructor(params: {
        scene: Phaser.Scene;
        x: number;
        y: number;
        direction: number;
        speed: number;
        radar: Radar;
    }) {
        super({ ...params, id: 0 });
    }
}

// Whose side an AI ship is on. Radar cannot tell: a track is geometry, an RWR
// contact is an emitter, and a friendly cargo ship's navigation radar paints
// the player exactly like a hostile's search radar does. The side only becomes
// known through identification — visually, or from a datalink declaration —
// which is what a mission's rules of engagement are built on.
export type Side = 'hostile' | 'friendly';

// The code a ship's IFF transponder answers to. One per group: 0 is the
// player's side, 1 the enemy's. A transponder replies only to an interrogation
// carrying its own code, so a ship never answers the other side's question -
// and silence is all the other side learns.
export type IffCode = 0 | 1;
export const IFF_CODE_PLAYER_SIDE: IffCode = 0;
export const IFF_CODE_ENEMY_SIDE: IffCode = 1;

export function iffCodeOf(side: Side): IffCode {
    return side === 'friendly' ? IFF_CODE_PLAYER_SIDE : IFF_CODE_ENEMY_SIDE;
}

// The airframe. 'cruiser' and 'cargo' follow the ship type; an 'interceptor' is
// a fighter (shipType 'cruiser', so doctrine is unchanged) with its own dart
// outline, whose cross-section falls out of that body like any other hull's.
export type HullType = 'cruiser' | 'cargo' | 'interceptor';

export class Target extends Ship {
    public readonly shipType: 'cruiser' | 'cargo';
    public readonly hull: HullType;
    public readonly side: Side;
    public controller?: AiUnitController;

    constructor(params: {
        scene: Phaser.Scene;
        x: number;
        y: number;
        direction: number;
        speed: number;
        radar: Radar;
        shipType: 'cruiser' | 'cargo';
        hull?: HullType;
        side?: Side;
    }) {
        const hull: HullType = params.hull ?? params.shipType;
        // The interceptor's picture is preloaded by the scene; a scene that
        // has not loaded it shows the cruiser's, but the body stays the dart.
        const hasPicture = hull !== 'interceptor' || params.scene.textures.exists('interceptor');
        super({
            ...params,
            texture: hull === 'cargo' ? 'cargo' : hull === 'interceptor' && hasPicture ? 'interceptor' : 'ship',
            outline: hull === 'interceptor' ? SHIP_OUTLINES.interceptor : undefined,
        });
        this.hull = hull;
        this.shipType = params.shipType;
        this.side = params.side ?? 'hostile';
    }

    get iffCode(): IffCode {
        return iffCodeOf(this.side);
    }

    setController(controller: AiUnitController) {
        this.controller = controller;
    }
}
