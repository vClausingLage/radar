import Phaser from 'phaser';
import Game from './game';
import { GasCloud } from '../entities/gasCloud';
import { Asteroid } from '../entities/asteroid';
import { PlayerShip, Target } from '../entities/ship';
import { Flight } from '../controller/flight';
import { AiUnitController } from '../controller/aiUnitController';
import type { Archetype } from '../controller/pilot';
import { targetShipSettings } from '../settings';

// The scene the in-game radar tests run in.
//
// It is the real game — same factories, same player ship, same per-frame radar,
// physics and AI loop — with an empty world, so a test builds exactly the
// geometry it wants to measure and nothing else emits, moves or shoots. Tests
// that ran against a hand-built rig instead would only prove the rig works.
export class TestScene extends Game {
    // Text lines of the results overlay, cleared before each render.
    private resultLines: Phaser.GameObjects.Text[] = [];

    constructor() {
        super('Tests');
    }

    // IFF is on, as in free play; a test that wants the world without it
    // (the control run of an IFF test) switches it off here.
    iffEnabled = true;
    iffAvailable(): boolean {
        return this.iffEnabled;
    }

    // A test counts frames, and was written against one radar update per frame
    // carrying that frame's own time: it asks for "100 frames" and expects 100
    // sweeps' worth of radar. So the test scene steps once per frame, whatever
    // the browser's frame time (a swiftshader run is far slower than 60 Hz),
    // instead of the fixed 60 Hz ticks the game itself runs on.
    protected advanceSimClock(deltaMs: number): number {
        this.simStepMs = deltaMs;
        return 1;
    }

    // A test owns the whole world: no scenario ships, no briefing overlay.
    protected buildScenario(): void {}
    protected showBriefing(): void {}
    // Nor sky or detonation effects: they are looks, and the suite is calibrated
    // to this scene's bare frame time and to its seeded Math.random stream.
    protected hasScenery(): boolean { return false; }

    create(): void {
        super.create();
        this.iffEnabled = true;
        // Every test states its geometry as a bearing and range from the player,
        // so the player holds station — under its own power it would drift a
        // tenth of a pixel per frame and slowly invalidate those ranges.
        this.player?.setCurrentSpeed(0);
    }

    getPlayer(): PlayerShip | undefined {
        return this.player;
    }

    // Place an inert reflector at a bearing/range from the player.
    //
    // A drone is a prop, not an opponent: its AI is detached (so it neither
    // manoeuvres nor shoots nor switches its own radar mode behind the test's
    // back) and its transmitter is off unless the test wants it emitting. That
    // way the only emissions in a test are the ones the test asked for, while
    // the hull still reflects the player's beam like any other ship.
    spawnDrone(opts: {
        bearingDeg: number;
        rangePx: number;
        facingDeg?: number;
        emitting?: boolean;
        // Cruise speed in px per step, for tests that need the drone under
        // way (MTI's moving contact). 0 — holding station — by default.
        speed?: number;
        // Which hull to place. It decides how big a reflector the drone is �?"
        // a cargo hauler is more than twice the cross-section of a cruiser
        // broadside, and no bigger than one bow-on �?" so any test about
        // detection range has to say which one it means.
        hull?: 'cruiser' | 'cargo';
        // Whose side the hull is on, which sets the code its transponder
        // answers to: hostile (code 1) unless the test says otherwise.
        side?: 'hostile' | 'friendly';
    }): Target {
        const player = this.player;
        if (!player) throw new Error('TestScene: no player to place a drone against');

        const rad = Phaser.Math.DegToRad(opts.bearingDeg);
        const drone = this.add.target({
            x: player.x + Math.cos(rad) * opts.rangePx,
            y: player.y + Math.sin(rad) * opts.rangePx,
            // Nose back at the player by default �?" that is the aspect the
            // jamming and RWR geometry care about.
            direction: opts.facingDeg ?? opts.bearingDeg + 180,
            speed: opts.speed ?? 0,
            type: opts.hull ?? 'cruiser',
            activity: 'inactive',
            side: opts.side,
        });

        drone.controller?.destroy();
        drone.controller = undefined;
        if (!opts.emitting) drone.radar.setMode('emcon');

        this.targets.push(drone);
        return drone;
    }

    // A free-flying scripted cruiser at an absolute world position, with its
    // brain on: it patrols, tracks, shoots. For tests about what AI ships do to
    // each other.
    spawnAiShip(opts: {
        x: number;
        y: number;
        direction: number;
        speed: number;
        side?: 'hostile' | 'friendly';
        // Whose doctrine it flies. Left out, the factory's default.
        archetype?: Archetype;
    }): Target {
        const ship = this.add.target({ ...opts, type: 'cruiser' });
        this.targets.push(ship);
        return ship;
    }

    // Turn the thermal false alarms off on every radar now in the scene, for a
    // test about flying or aiming: one noise spike painted twice is a track the
    // doctrine chases, and which seed paints it is not what such a test asks
    // about. The detector still draws its dice, so nothing else shifts. Call
    // it after the ships are spawned.
    muteFalseAlarms(): void {
        const ships = [this.player, ...this.targets];
        for (const ship of ships) ship?.radar.setFalseAlarmFactor(0);
    }

    // Place a two-ship flight at an absolute world position (a formation test
    // wants room to manoeuvre, not a spot relative to the player). Scripted
    // brains throughout: a test never reaches for the network. `inert` makes
    // the pair props, like a drone: AI detached, radars in EMCON, holding
    // station - for measuring how the flight looks to someone else's radar.
    spawnFlight(opts: {
        x: number;
        y: number;
        direction: number;
        speed: number;
        wingSide?: 1 | -1;
        inert?: boolean;
        // The plan the pair flies; the hunter's unless a test is about another.
        archetype?: Archetype;
    }): Flight {
        const flight = this.add.flight({
            x: opts.x,
            y: opts.y,
            direction: opts.direction,
            speed: opts.speed,
            wingSide: opts.wingSide,
            archetype: opts.archetype ?? 'hunter',
        });
        if (opts.inert) {
            for (const ship of flight.members()) {
                ship.controller?.destroy();
                ship.controller = undefined;
                ship.radar.setMode('emcon');
                ship.setCurrentSpeed(0);
            }
        }
        this.targets.push(...flight.members());
        return flight;
    }

    // The player's escort (J.2): a friendly scripted wingman on the player's
    // wing, both on one datalink. The player holds station in the test scene,
    // so the wing settles on a fixed station beside it.
    spawnEscort(opts: { speed?: number; wingSide?: 1 | -1 } = {}): Flight<PlayerShip> {
        const player = this.player;
        if (!player) throw new Error('TestScene: no player to escort');
        const escort = this.add.escort({ player, speed: opts.speed ?? 0.1, wingSide: opts.wingSide });
        this.targets.push(escort.wing);
        return escort;
    }

    // Give an inert flight its scripted brains back, mid-test. A flight spawned
    // inert holds still with its radars where the test put them, so a picture
    // can be built to the test's liking; arming it then starts the doctrine
    // from that picture instead of racing it.
    armFlight(flight: Flight, archetype: Archetype = 'hunter'): void {
        const roles: [Target, 'lead' | 'wing'][] = [[flight.lead, 'lead'], [flight.wing, 'wing']];
        for (const [ship, role] of roles) {
            const controller = new AiUnitController({
                scene: this, ship, turnRate: targetShipSettings.TURN_RATE_CRUISER, radar: ship.radar, activity: 'active', archetype,
            });
            ship.setController(controller);
            controller.joinFlight(flight, role);
        }
    }

    // Place a solid rock at a bearing/range from the player, sized to the
    // radius a test wants. Registered as terrain, so it shadows every radar
    // in the scene — the ship radar's beam, the ground map and the missile
    // seekers' returns alike.
    spawnAsteroid(opts: {
        bearingDeg: number;
        rangePx: number;
        radiusPx: number;
    }): Asteroid {
        const player = this.player;
        if (!player) throw new Error('TestScene: no player to place a rock from');

        const rad = Phaser.Math.DegToRad(opts.bearingDeg);
        return this.registerTerrain(this.add.asteroid({
            position: {
                x: player.x + Math.cos(rad) * opts.rangePx,
                y: player.y + Math.sin(rad) * opts.rangePx,
            },
            direction: 0,
            speed: 0,
            bodyRadius: opts.radiusPx,
            // A test's rock holds still and holds its shape: no drift, no spin.
            spin: false,
            angle: 0,
        }));
    }

    // Lay a band of absorbing gas across the world, given as a bearing/range
    // from the player (the centre of the band) and the direction the band runs
    // in. Spawned fully formed: a test measures what a cloud does, not how long
    // it took to get there.
    spawnGasCloud(opts: {
        bearingDeg: number;
        rangePx: number;
        alongDeg: number;
        lengthPx: number;
        radius?: number;
        density?: number;
    }): GasCloud {
        const player = this.player;
        if (!player) throw new Error('TestScene: no player to place a cloud against');

        const toCentre = Phaser.Math.DegToRad(opts.bearingDeg);
        const centreX = player.x + Math.cos(toCentre) * opts.rangePx;
        const centreY = player.y + Math.sin(toCentre) * opts.rangePx;

        const along = Phaser.Math.DegToRad(opts.alongDeg);
        const halfX = Math.cos(along) * opts.lengthPx / 2;
        const halfY = Math.sin(along) * opts.lengthPx / 2;

        const cloud = this.add.gasCloud({
            from: { x: centreX - halfX, y: centreY - halfY },
            to: { x: centreX + halfX, y: centreY + halfY },
            radius: opts.radius,
            density: opts.density,
            spreadMs: 0,
        });

        this.gasClouds.push(cloud);
        return cloud;
    }

    // Draw the finished run over the world, so the result is visible in the game
    // rather than only in the console.
    showResults(title: string, lines: { text: string; ok: boolean }[]): void {
        this.resultLines.forEach(line => line.destroy());
        this.resultLines = [];

        const header = this.add.text(16, 12, title, {
            font: '18px Courier',
            color: '#ffffff',
            backgroundColor: '#000000cc',
            padding: { x: 8, y: 4 },
        }).setScrollFactor(0).setDepth(2000);
        this.resultLines.push(header);

        lines.forEach((line, i) => {
            this.resultLines.push(this.add.text(16, 48 + i * 20, line.text, {
                font: '14px Courier',
                color: line.ok ? '#00ff88' : '#ff4040',
                backgroundColor: '#000000cc',
                padding: { x: 8, y: 2 },
            }).setScrollFactor(0).setDepth(2000));
        });
    }
}
