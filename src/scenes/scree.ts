import Game from './game';

// Where the rocks sit: two banks with a gap between them on the player's lane,
// and two loose rocks on the player's side of it. Inside a bank the rocks stand
// close enough that the clutter around one runs into the next: a hull flying
// across the beam in front of a bank stays in the notch for the length of it.
// Fixed, so a rematch is the same field.
const ROCKS: { x: number; y: number; angle: number }[] = [
    { x: 700, y: 1420, angle: 20 }, { x: 960, y: 1360, angle: 140 }, { x: 1220, y: 1400, angle: 75 },
    { x: 1980, y: 1400, angle: 200 }, { x: 2220, y: 1360, angle: 310 }, { x: 2380, y: 1520, angle: 45 },
    { x: 1300, y: 1900, angle: 250 }, { x: 1930, y: 1880, angle: 100 },
];
const ROCK_RADIUS_PX = 70;

// Free-play theatre 2 - SCREE. A rock field between the player and two
// hostiles who know how to use it. A rock shadows a radar and the clutter it
// paints gives a notch to hide a beaming hull in: a contact flying across the
// beam (Doppler near zero) vanishes into rock returns, and so does the player.
// A grinder that beams back, and a stalker that hides by staying dark.
export default class Scree extends Game {
    constructor() {
        super('Scree');
    }

    protected buildTerrain(): void {
        for (const rock of ROCKS) {
            this.registerTerrain(this.add.asteroid({
                position: { x: rock.x, y: rock.y },
                direction: 0,
                speed: 0,
                bodyRadius: ROCK_RADIUS_PX,
                angle: rock.angle,
                spin: false,
            }));
        }
    }

    // In front of the gap and about a display radius short of the banks: at the
    // default start the fight came out of the rocks before it began.
    protected playerStart(): { x: number; y: number; direction: number } {
        return { x: 1600, y: 2050, direction: -90 };
    }

    // Each starts in the clutter on the player's side of a bank, and hears the
    // player's search from the first sweeps. Only a pilot who is searched while he
    // stands in clutter beams (decision_tree.md, B.3): the grinder here. The
    // stalker's own answer to a search is the ambush. After the campaign the hull
    // escalates but the pilot stays a grinder: a hunter never beams.
    protected buildScenario(): void {
        this.targets.push(
            this.add.target({ x: 1120, y: 1530, direction: 180, speed: .1, type: 'cruiser', archetype: 'stalker' }),
            this.add.target({ x: 2000, y: 1530, direction: 0, speed: .1, type: 'cruiser', ...this.escalate(), archetype: 'grinder' }),
        );
    }

    protected hasObjective(): boolean {
        return true;
    }

    protected briefingMessage(): string {
        return 'SCREE. Two banks of rock with a gap between them, and a hostile at each. LESSON: beaming and MTI. In front of a rock your search radar filters out whatever flies across its beam, and the rock\'s echo with it - so the grinder, when you search it, turns its flank to you and fades. Close in until it burns through, or go silent (EMCON): nobody beams a radar he cannot hear. It works for you too, against a search, not against a lock. The stalker stays dark and ambushes.';
    }
}
