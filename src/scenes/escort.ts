import Game from './game';
import { world } from '../settings';

// Where the Mule crosses: a lane square across the middle of the world, so the
// hauler passes between the player and the hostile flight and sits in the
// player's track gate on the way.
const MULE_LANE_Y = 1250;
const FORMATION_OFFSET = 700;
const MULE_SPEED = 0.06;

// Free-play theatre 5 - ESCORT. The player leads a two-ship element: a friendly
// AI wingman flies on the player's wing and the pair share one datalink. Against
// them, a hostile flight; between them, a friendly hauler (a Mule) crossing the
// lane with its transponder answering.
//
// What it teaches is what a datalink does and does not tell you. The wing's
// PPLI puts it on your own track list as a friend - marked with a blue
// circle, never a contact, never lockable, never a target of your wingman's missiles - and
// its emitter is no threat on your RWR. But PPLI is geometry: a hostile that
// flies inside the wing's gate reads as the wing too (it is marked
// a friend). The Mule is the other half. Nothing marks it friendly until you ask
// (I), and it looks exactly like a bogey on the way across your nose.
export default class Escort extends Game {
    constructor() {
        super('Escort');
    }

    // Well south of the hostile flight, nose north, with the lane between.
    protected playerStart(): { x: number; y: number; direction: number } {
        return { x: world.WIDTH / 2, y: MULE_LANE_Y + FORMATION_OFFSET, direction: 270 };
    }

    protected buildScenario(): void {
        const player = this.player;
        if (!player) return;

        // The wing is a friendly hull in the scene: the objective counts only
        // hostiles, and the player's radar sees it as the friend it is.
        const escort = this.add.escort({ player, speed: .1 });
        this.targets.push(escort.wing);

        const flight = this.add.flight({
            x: world.WIDTH / 2,
            y: MULE_LANE_Y - FORMATION_OFFSET,
            direction: 90,
            speed: .1,
            ...this.escalate(),
        });
        this.targets.push(...flight.members());

        // The Mule: a hauler, friendly, flying its lane west to east. It never
        // attacks, and nothing on the radar picture says whose it is.
        this.targets.push(this.add.target({
            // Cross the centreline at 61–78 s, before a straight-in merge at 117 s.
            x: world.WIDTH / 2 - this.layout.between(220, 280),
            y: MULE_LANE_Y,
            direction: 0,
            speed: MULE_SPEED,
            type: 'cargo',
            side: 'friendly',
            route: [{ x: world.WIDTH - world.BORDER_MARGIN, y: MULE_LANE_Y }],
        }));
    }

    // Won when both of the flight are down; the Mule and the wing are friends.
    protected hasObjective(): boolean {
        return true;
    }

    // Fragments chip here: a Mule that a near miss only wounds limps on to its
    // destination, and a hurt cruiser breaks off.
    protected fragDamage(): boolean {
        return true;
    }

    protected briefingMessage(): string {
        return 'ESCORT. You lead a two-ship element: your wingman flies on your wing and you share a datalink. A hostile flight is inbound from the north and a friendly hauler, a Mule, is crossing the lane between you. LESSON: PPLI and IFF. Your wing is a friend on the link - it is marked with a blue circle and your radar will not lock it - but PPLI is only a position: a hostile that closes inside your wing\'s gate reads as your wing: two blue circles where there is one wing. The Mule is a plain contact until you ask: press I before you shoot anything that crosses your nose. Your wing shoots what it is sorted, never you. DAMAGE IS ON: the VIM-220 and VIM-90 chip a hull and burst on a near miss, so a hit is not always a kill. The VIM-177 still kills.';
    }
}
