import Phaser from 'phaser';
import type { Ship } from './ship';
import { missileSettings } from './entitySettings';
import type { Vector2 } from '../types';
import { MissileRadar } from '../radar/systems/modules/missileRadar';
import { IrSeeker } from '../radar/systems/modules/irSeeker';
import { Exhaust, EXHAUST_NOZZLES, MISSILE_EXHAUST } from './exhaust';
import { MISSILE_FLIGHT, MissileMotor } from '../radar/data/missileMotor';

export interface BaseMissile {
    direction: {
        x: number;
        y: number;
    };
    targetId?: number;
    owner?: Ship; // Reference to the ship that fired this missile
    missileType: string;
    missileGuidance: string;
    motor: MissileMotor;
    lifetime: number;
    missileSpeed: number;
    missileAge: number;
    missileTurnSpeed: number;
    missileWarhead: 'high-explosive' | 'fragmentation';
}

export type Missile = SARHMissile | ActiveRadarMissile | InfraredMissile;

// Keep the shared texture key used by collision detection and the original
// frame dimensions used by Matter. Only the nose paint varies by model.
export function createMissileFrames(textures: Phaser.Textures.TextureManager): void {
    if (textures.exists('missile')) return;
    const source = textures.get('missileSource').getSourceImage() as HTMLImageElement;
    const { width, height } = source;
    const models = ['VIM-220', 'VIM-177', 'VIM-90'] as const;
    const sheet = textures.createCanvas('missile', width * models.length, height);
    if (!sheet) return;
    const ctx = sheet.getContext();
    ctx.drawImage(source, 0, 0);
    // The painted flame occupies the five columns between the tail fins.
    ctx.clearRect(0, 3, 5, 8);
    models.forEach((model, index) => {
        const pixels = ctx.getImageData(0, 0, width, height);
        const { data } = pixels;
        for (let y = 0; y < height; y++) {
            for (let x = 24; x < width; x++) {
                const i = (y * width + x) * 4;
                const [r, g, b] = data.subarray(i, i + 3);
                if (r <= Math.max(g, b) + 10) continue;
                if (model === 'VIM-177') data.set([b, g + (r - g) * 0.4, r], i);
                if (model === 'VIM-90') data.set([g, r, b], i);
            }
        }
        ctx.putImageData(pixels, index * width, 0);
        sheet.add(model, 0, index * width, 0, width, height);
    });
    sheet.refresh();
}

export class SARHMissile extends Phaser.Physics.Matter.Sprite implements BaseMissile {
    direction: { x: number; y: number; };
    targetId?: number;
    owner?: Ship;
    missileType = 'VIM-177' as const;
    missileGuidance = 'semi-active' as const;
    motor = new MissileMotor(MISSILE_FLIGHT[this.missileType].burnTime);
    lifetime = MISSILE_FLIGHT[this.missileType].lifetime;
    get missileSpeed(): number { return MISSILE_FLIGHT[this.missileType].speed * this.motor.speed; }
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
    }
    
    constructor(scene: Phaser.Scene, params: { x: number; y: number; dirX: number; dirY: number }) {
        super(scene.matter.world, params.x, params.y, 'missile', 'VIM-177');
        this.direction = { x: params.dirX, y: params.dirY };
        scene.add.existing(this);
        this.setFrictionAir(0); // Remove air friction for space physics
        this.updateHeading(params.dirX, params.dirY);
        this.setVelocity(this.direction.x * this.missileSpeed, this.direction.y * this.missileSpeed);
        this.exhaust = new Exhaust(scene, this, EXHAUST_NOZZLES.missile, MISSILE_EXHAUST);
    }

    preUpdate(time: number, delta: number): void {
        super.preUpdate(time, delta);
        this.exhaust.setNozzleRunning(0, this.motor.firing);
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
    motor = new MissileMotor(MISSILE_FLIGHT[this.missileType].burnTime);
    lifetime = MISSILE_FLIGHT[this.missileType].lifetime;
    get missileSpeed(): number { return MISSILE_FLIGHT[this.missileType].speed * this.motor.speed; }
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
    }
    
    constructor(scene: Phaser.Scene, params: { x: number; y: number; dirX: number; dirY: number }) {
        super(scene.matter.world, params.x, params.y, 'missile', 'VIM-220');
        this.direction = { x: params.dirX, y: params.dirY };
        scene.add.existing(this);
        this.setFrictionAir(0); // Remove air friction for space physics
        this.updateHeading(params.dirX, params.dirY);
        this.setVelocity(this.direction.x * this.missileSpeed, this.direction.y * this.missileSpeed);
        this.exhaust = new Exhaust(scene, this, EXHAUST_NOZZLES.missile, MISSILE_EXHAUST);
    }

    preUpdate(time: number, delta: number): void {
        super.preUpdate(time, delta);
        this.exhaust.setNozzleRunning(0, this.motor.firing);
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
    motor = new MissileMotor(MISSILE_FLIGHT[this.missileType].burnTime);
    lifetime = MISSILE_FLIGHT[this.missileType].lifetime;
    get missileSpeed(): number { return MISSILE_FLIGHT[this.missileType].speed * this.motor.speed; }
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
    }

    constructor(scene: Phaser.Scene, params: { x: number; y: number; dirX: number; dirY: number }) {
        super(scene.matter.world, params.x, params.y, 'missile', 'VIM-90');
        this.direction = { x: params.dirX, y: params.dirY };
        scene.add.existing(this);
        this.setFrictionAir(0); // Remove air friction for space physics
        this.updateHeading(params.dirX, params.dirY);
        this.setVelocity(this.direction.x * this.missileSpeed, this.direction.y * this.missileSpeed);
        this.exhaust = new Exhaust(scene, this, EXHAUST_NOZZLES.missile, MISSILE_EXHAUST);
    }

    preUpdate(time: number, delta: number): void {
        super.preUpdate(time, delta);
        this.exhaust.setNozzleRunning(0, this.motor.firing);
        this.exhaust.update();
    }

    destroy(fromScene?: boolean): void {
        this.exhaust?.destroy();
        super.destroy(fromScene);
    }
}
