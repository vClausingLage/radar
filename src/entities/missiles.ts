import Phaser from 'phaser';
import type { Ship } from './ship';
import { missileSettings } from './entitySettings';
import type { Vector2 } from '../types';
import { MissileRadar } from '../radar/systems/modules/missileRadar';
import { IrSeeker } from '../radar/systems/modules/irSeeker';
import { Exhaust, EXHAUST_NOZZLES, MISSILE_EXHAUST } from './exhaust';

// Single source of truth for missile flight envelopes. `speed` is per physics
// step (px), `burnTime` is in seconds, `turnSpeed` is the steering rate. The
// missile classes initialise their fields from here, and the radar derives the
// max-range indicator from it — so there is only one place to retune.
export const MISSILE_FLIGHT = {
    'VIM-177': { speed: missileSettings['VIM-177'].SPEED, burnTime: missileSettings['VIM-177'].BURN_TIME, turnSpeed: missileSettings['VIM-177'].TURN_SPEED },
    'VIM-220': { speed: missileSettings['VIM-220'].SPEED, burnTime: missileSettings['VIM-220'].BURN_TIME, turnSpeed: missileSettings['VIM-220'].TURN_SPEED },
    'VIM-90': { speed: missileSettings['VIM-90'].SPEED, burnTime: missileSettings['VIM-90'].BURN_TIME, turnSpeed: missileSettings['VIM-90'].TURN_SPEED },
} as const;

export interface BaseMissile {
    direction: {
        x: number;
        y: number;
    };
    targetId?: number;
    owner?: Ship; // Reference to the ship that fired this missile
    missileType: string;
    missileGuidance: string;
    missileBurnTime: number;
    missileSpeed: number;
    missileAge: number;
    missileTurnSpeed: number;
    missileWarhead: 'high-explosive' | 'fragmentation';
}

export type Missile = SARHMissile | ActiveRadarMissile | InfraredMissile;

export class SARHMissile extends Phaser.Physics.Matter.Sprite implements BaseMissile {
    direction: { x: number; y: number; };
    targetId?: number;
    owner?: Ship;
    missileType = 'VIM-177' as const;
    missileGuidance = 'semi-active' as const;
    missileBurnTime = MISSILE_FLIGHT['VIM-177'].burnTime;
    missileSpeed = MISSILE_FLIGHT['VIM-177'].speed;
    missileTurnSpeed = MISSILE_FLIGHT['VIM-177'].turnSpeed;
    missileAge: number = 0;
    missileWarhead: 'high-explosive' | 'fragmentation' = 'high-explosive';
    private readonly exhaust: Exhaust;
    updateHeading(dirX: number, dirY: number): void {
        // normalize
        const mag = Math.sqrt(dirX * dirX + dirY * dirY) || 1;
        this.direction = { x: dirX / mag, y: dirY / mag };
        // set rotation
        this.setAngle(Phaser.Math.RadToDeg(Math.atan2(this.direction.y, this.direction.x)));
        // set velocity via Arcade physics
        this.setVelocity(this.direction.x * this.missileSpeed, this.direction.y * this.missileSpeed);
    }
    
    constructor(scene: Phaser.Scene, params: { x: number; y: number; dirX: number; dirY: number }) {
        super(scene.matter.world, params.x, params.y, 'missile');
        this.direction = { x: params.dirX, y: params.dirY };
        scene.add.existing(this);
        this.setFrictionAir(0); // Remove air friction for space physics
        this.updateHeading(params.dirX, params.dirY);
        this.exhaust = new Exhaust(scene, this, EXHAUST_NOZZLES.missile, MISSILE_EXHAUST);
    }

    preUpdate(time: number, delta: number): void {
        super.preUpdate(time, delta);
        this.exhaust.update();
    }

    destroy(fromScene?: boolean): void {
        this.exhaust?.destroy();
        super.destroy(fromScene);
    }
}

export class ActiveRadarMissile extends Phaser.Physics.Matter.Sprite implements BaseMissile {
    direction: { x: number; y: number; };
    targetId?: number;
    owner?: Ship;
    // True when targetId is a track number on the flight datalink (the flight
    // mate's own numbering), not one of the launching radar's tracks.
    targetViaLink = false;
    // Where the launching radar (or the link) last put that target, kept by the
    // missile's own inertial platform: it flies there if the track is lost, and
    // wakes its seeker on the way. On the link a track that reappears near it is
    // the same target under a new number (see MissileGuidance).
    aimPos?: { x: number; y: number };
    // A renumbering is a one-off event (the mate's tracker re-formed); a missile
    // that has already taken a new number does not go on hopping to whatever
    // track is near it.
    linkRebound = false;
    missileType = 'VIM-220' as const;
    missileGuidance = 'active' as const;
    missileBurnTime = MISSILE_FLIGHT['VIM-220'].burnTime;
    missileSpeed = MISSILE_FLIGHT['VIM-220'].speed;
    missileTurnSpeed = MISSILE_FLIGHT['VIM-220'].turnSpeed;
    missileAge: number = 0;
    missileWarhead: 'high-explosive' | 'fragmentation' = 'fragmentation';
    // Distance (px) to the target at which the onboard seeker comes online.
    activeRadarActivationRange = missileSettings['VIM-220'].ACTIVE_RADAR_ACTIVATION_RANGE;
    // The missile's own radar (RWS search → STT track). Off until activated.
    missileRadar = new MissileRadar(
        missileSettings['VIM-220'].ACTIVE_RADAR_RANGE,
        missileSettings['VIM-220'].ACTIVE_RADAR_AZIMUTH,
    );
    waypointRoute: { first: Vector2; directionPoint: Vector2; reachedFirst: boolean } | null = null;
    private readonly exhaust: Exhaust;

    isActiveRadarEnabled(): boolean {
        return this.missileRadar.isActive();
    }

    updateHeading(dirX: number, dirY: number): void {
        const mag = Math.sqrt(dirX * dirX + dirY * dirY) || 1;
        this.direction = { x: dirX / mag, y: dirY / mag };
        this.setAngle(Phaser.Math.RadToDeg(Math.atan2(this.direction.y, this.direction.x)));
        this.setVelocity(this.direction.x * this.missileSpeed, this.direction.y * this.missileSpeed);
    }
    
    constructor(scene: Phaser.Scene, params: { x: number; y: number; dirX: number; dirY: number }) {
        super(scene.matter.world, params.x, params.y, 'missile');
        this.direction = { x: params.dirX, y: params.dirY };
        scene.add.existing(this);
        this.setFrictionAir(0); // Remove air friction for space physics
        this.updateHeading(params.dirX, params.dirY);
        this.exhaust = new Exhaust(scene, this, EXHAUST_NOZZLES.missile, MISSILE_EXHAUST);
    }

    preUpdate(time: number, delta: number): void {
        super.preUpdate(time, delta);
        this.exhaust.update();
    }

    destroy(fromScene?: boolean): void {
        this.exhaust?.destroy();
        super.destroy(fromScene);
    }
}

// VIM-90 (IR): fire-and-forget on its own heat seeker. Launched with tone - the
// seeker already looking at the target (FireControl.fireVim90) - it needs
// nothing from the ship after the rail: no illumination, no datalink. It
// emits nothing either, so the target's RWR never hears it coming.
export class InfraredMissile extends Phaser.Physics.Matter.Sprite implements BaseMissile {
    direction: { x: number; y: number; };
    targetId?: number;
    owner?: Ship;
    missileType = 'VIM-90' as const;
    missileGuidance = 'infrared' as const;
    missileBurnTime = MISSILE_FLIGHT['VIM-90'].burnTime;
    missileSpeed = MISSILE_FLIGHT['VIM-90'].speed;
    // Turn-rate limit (deg/s) on what proportional navigation commands.
    missileTurnSpeed = MISSILE_FLIGHT['VIM-90'].turnSpeed;
    missileAge: number = 0;
    missileWarhead: 'high-explosive' | 'fragmentation' = 'fragmentation';
    // The seeker, handed over from the rail already looking at its source.
    seeker = new IrSeeker();
    // Line of sight the seeker measured last tick: proportional navigation
    // steers on how fast it turns.
    lastLosDeg: number | null = null;
    private readonly exhaust: Exhaust;

    updateHeading(dirX: number, dirY: number): void {
        const mag = Math.sqrt(dirX * dirX + dirY * dirY) || 1;
        this.direction = { x: dirX / mag, y: dirY / mag };
        this.setAngle(Phaser.Math.RadToDeg(Math.atan2(this.direction.y, this.direction.x)));
        this.setVelocity(this.direction.x * this.missileSpeed, this.direction.y * this.missileSpeed);
    }

    constructor(scene: Phaser.Scene, params: { x: number; y: number; dirX: number; dirY: number }) {
        super(scene.matter.world, params.x, params.y, 'missile');
        this.direction = { x: params.dirX, y: params.dirY };
        scene.add.existing(this);
        this.setFrictionAir(0); // Remove air friction for space physics
        this.updateHeading(params.dirX, params.dirY);
        this.exhaust = new Exhaust(scene, this, EXHAUST_NOZZLES.missile, MISSILE_EXHAUST);
    }

    preUpdate(time: number, delta: number): void {
        super.preUpdate(time, delta);
        this.exhaust.update();
    }

    destroy(fromScene?: boolean): void {
        this.exhaust?.destroy();
        super.destroy(fromScene);
    }
}
