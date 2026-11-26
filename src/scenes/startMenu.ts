import Phaser from 'phaser';
import { gamepadSettings } from '../settings';
import MenuBackdrop from './menuBackdrop';
import type { Difficulty } from '../controller/pilot';

export type ScenarioKey = 'duel' | 'occluded' | 'skirmish';

interface ScenarioOption {
    key: ScenarioKey;
    label: string;
}

const SCENARIOS: ScenarioOption[] = [
    { key: 'duel', label: 'Duel — one idle ship to engage' },
    { key: 'occluded', label: 'Cover — idle ship behind an asteroid' },
    { key: 'skirmish', label: 'Skirmish — mixed ships & asteroids' },
];

// Free-play theatres: each one sim rule turned into a lesson, its own scene.
const THEATRES: { key: string; label: string }[] = [
    { key: 'Blind', label: 'BLIND' },
    { key: 'Scree', label: 'SCREE' },
    { key: 'TheDoor', label: 'THE DOOR' },
    { key: 'Phantom', label: 'PHANTOM' },
];

// The opposition's pilots, easiest first; cycled by the one line under START.
// Reaction bands and commit range follow it, never speed or sensors.
const DIFFICULTIES: Difficulty[] = ['rookie', 'regular', 'veteran'];

const CAMPAIGN: { key: string; label: string }[] = [
    { key: 'Level1', label: '1 — MULE TRAIN' },
    { key: 'Level2', label: '2 — SHEPHERD' },
    { key: 'Level3', label: '3 — BACKDOOR' },
];

const CONTROLS = [
    'A / D  turn      W / S  throttle up / down',
    'R  RWS search   V  TWS   X  RWS > TWS > IRST > EMCON',
    'E  lock (STT, or IRST in IRST)   ESC  break lock',
    'F  pick next target (lock and TWS shot go to it)',
    'Q  cycle missiles   1 / 2 / 3  VIM-177 / 220 / 90   SPACE  fire',
    'T  deploy chaff      J  jammer      I  IFF      M  menu',
    'K  receiver video   G  engineering console',
    'Turn rate follows throttle: stopped, the ship cannot turn',
    'C  ask Disco for a bogey dope (campaign)',
    'SHIFT + left click  set VIM-220 waypoint',
    'SHIFT + right click  clear VIM-220 waypoints',
];

const GAMEPAD_CONTROLS = [
    'L-stick  turn',
    'A  fire      B  lock (STT / IRST)',
    'X  chaff     Y  jammer',
    'R1  RWS > TWS > IRST > EMCON',
    'L1  faster   L2  slower',
    'D-pad left  cycle missiles',
    'D-pad up  IFF',
    'D-pad right  pick next target',
    'D-pad down  bogey dope',
    'START  cold start switch, next',
    'SELECT  back to menu',
    'Menus  D-pad or stick, then A',
    'Touch  zoom',
];

const REPO_URL ='https://github.com/vClausingLage/radar';

// The menu is laid out on this fixed sheet and the camera zooms the sheet to
// fit the black column left of the bridge (MenuBackdrop.layout). Laid out
// against the window itself, a laptop screen (under ~850 px tall) put the
// controls text on top of the campaign buttons and cut the last entries off.
const MENU_DESIGN_W_PX = 460;
const MENU_DESIGN_H_PX = 800;

// The theatre buttons sit this far either side of the sheet's centre line.
const THEATRE_COLUMN_OFFSET_PX = 100;

const PAD = Phaser.Input.Gamepad.Configs.XBOX_360;

// Padding (px) between a menu item and the cursor frame drawn around it.
const PAD_CURSOR_MARGIN_PX = 4;

// Set by the desktop wrapper (desktop/preload.cjs). A browser tab is the player's
// to close, so the web build has no such thing and offers no QUIT.
const desktopApp = (window as unknown as { desktopApp?: { quit(): void } }).desktopApp;

export default class StartMenu extends Phaser.Scene {
    private selected: ScenarioKey = 'duel';
    // How hard the free-play and campaign opposition is flown, passed to the
    // scene as init data. Kept on the instance, so it survives a return here.
    private difficulty: Difficulty = 'regular';
    private difficultyLine?: Phaser.GameObjects.Text;
    private scenarioButtons: Phaser.GameObjects.Text[] = [];
    // The menu items in pad order. A press is an emitted pointerdown, so pad and
    // touch run one code path per item.
    private padItems: Phaser.GameObjects.Text[] = [];
    private padCursor = 0;
    // The cursor stays hidden until the pad is used. The first press only reveals
    // it, because a browser needs one press just to reveal the pad to the page,
    // and that press must not launch whatever item happens to be first.
    private padCursorFrame?: Phaser.GameObjects.Graphics;
    private padCursorShown = false;
    private stickStepTaken = false;
    // The key and pad bindings, shown over the menu column on CONTROLS.
    private controlsPanel?: Phaser.GameObjects.Container;

    constructor() {
        super('StartMenu');
    }

    preload(): void {
        this.load.image('github_logo', 'github_logo.png');
    }

    create(): void {
        const cx = MENU_DESIGN_W_PX / 2;
        // The bridge picture runs as its own scene underneath, with its own camera.
        this.scene.launch('MenuBackdrop');
        this.scene.sendToBack('MenuBackdrop');
        this.fitToWindow();
        const onResize = () => this.fitToWindow();
        this.scale.on(Phaser.Scale.Events.RESIZE, onResize);
        this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
            this.scale.off(Phaser.Scale.Events.RESIZE, onResize);
            this.scene.stop('MenuBackdrop');
        });
        // Phaser reuses the scene instance: the campaign's M / ENTER bring the
        // menu back, and last run's buttons were destroyed with its display list.
        this.scenarioButtons = [];

        // Title
        this.add.text(cx, 70, 'RADAR GAME', {
            fontSize: '48px',
            color: '#00ff00',
        }).setOrigin(0.5);

        // Start button
        const startButton = this.add.text(cx, 130, 'START GAME', {
            fontSize: '32px',
            color: '#ffffff',
            backgroundColor: '#000000',
            padding: { x: 20, y: 10 },
        }).setOrigin(0.5).setInteractive();

        startButton.on('pointerdown', () => {
            this.scene.start('Game', { scenario: this.selected, difficulty: this.difficulty });
        });
        startButton.on('pointerover', () => {
            startButton.setStyle({ backgroundColor: '#00ff00', color: '#000000' });
        });
        startButton.on('pointerout', () => {
            startButton.setStyle({ backgroundColor: '#000000', color: '#ffffff' });
        });

        // Difficulty: one line, a click (or A) steps rookie > regular > veteran.
        this.difficultyLine = this.add.text(cx, 184, '', {
            fontSize: '16px',
            color: '#ffffff',
            backgroundColor: '#000000',
            padding: { x: 14, y: 4 },
        }).setOrigin(0.5).setInteractive();
        this.difficultyLine.on('pointerdown', () => {
            this.difficulty = DIFFICULTIES[(DIFFICULTIES.indexOf(this.difficulty) + 1) % DIFFICULTIES.length];
            this.refreshDifficultyLine();
        });
        this.refreshDifficultyLine();

        // Scenario selector (under Start)
        this.add.text(cx, 212, 'SCENARIO', {
            fontSize: '16px',
            color: '#888888',
        }).setOrigin(0.5);

        SCENARIOS.forEach((scenario, i) => {
            const button = this.add.text(cx, 242 + i * 36, scenario.label, {
                fontSize: '18px',
                color: '#ffffff',
                backgroundColor: '#000000',
                padding: { x: 16, y: 4 },
            }).setOrigin(0.5).setInteractive();

            button.on('pointerdown', () => {
                this.selected = scenario.key;
                this.refreshScenarioButtons();
            });
            button.on('pointerover', () => {
                if (scenario.key !== this.selected) button.setStyle({ backgroundColor: '#222222' });
            });
            button.on('pointerout', () => {
                if (scenario.key !== this.selected) button.setStyle({ backgroundColor: '#000000' });
            });

            button.setData('key', scenario.key);
            this.scenarioButtons.push(button);
        });
        this.refreshScenarioButtons();

        // Theatres: a 2x2 grid of launch buttons, each its own scene.
        this.add.text(cx, 356, 'THEATRES', {
            fontSize: '16px',
            color: '#888888',
        }).setOrigin(0.5);
        const theatreButtons = THEATRES.map((theatre, i) =>
            this.createCampaignButton(cx + (i % 2 === 0 ? -THEATRE_COLUMN_OFFSET_PX : THEATRE_COLUMN_OFFSET_PX), 386 + Math.floor(i / 2) * 36, theatre.label, theatre.key, 18));

        // Campaign — its own scenes, independent of the practice scenarios.
        this.add.text(cx, 468, 'CAMPAIGN', {
            fontSize: '16px',
            color: '#888888',
        }).setOrigin(0.5);
        const campaignButtons = CAMPAIGN.map((level, i) => this.createCampaignButton(cx, 498 + i * 36, level.label, level.key, 18));

        // One versus two — its own scene, a two-ship hostile flight closing head-on —
        // and Escort, the player leading a friendly wingman on a datalink, beside it.
        const rowY = 498 + CAMPAIGN.length * 36;
        campaignButtons.push(
            this.createCampaignButton(cx - THEATRE_COLUMN_OFFSET_PX, rowY, 'ONE VERSUS TWO', 'OneOnOne', 18),
            this.createCampaignButton(cx + THEATRE_COLUMN_OFFSET_PX + 40, rowY, 'ESCORT', 'Escort', 18),
        );

        const controlsButton = this.createMenuButton(cx, 660, 'CONTROLS', () => this.toggleControlsPanel());

        this.createRepoLink();

        this.padItems = [startButton, this.difficultyLine, ...this.scenarioButtons, ...theatreButtons, ...campaignButtons, controlsButton];
        if (desktopApp) this.padItems.push(this.createMenuButton(cx, 716, 'QUIT', desktopApp.quit));
        this.controlsPanel = this.createControlsPanel();
        this.setupPadCursor();
    }

    // Zoom the design sheet into the black column left of the bridge, never
    // above life size, centred in that column.
    private fitToWindow(): void {
        const cam = this.cameras.main;
        const { width, height } = this.scale;
        const column = MenuBackdrop.layout(width, height).menuColumnPx;
        const fit = Math.min(1, column / MENU_DESIGN_W_PX, height / MENU_DESIGN_H_PX);
        cam.setZoom(fit);
        cam.centerOn(MENU_DESIGN_W_PX / 2 + (width - column) / (2 * fit), MENU_DESIGN_H_PX / 2);
    }

    // Both binding lists over the menu column. Opened and closed by CONTROLS;
    // a click anywhere on it closes it too.
    private createControlsPanel(): Phaser.GameObjects.Container {
        const style = { fontSize: '13px', color: '#aaaaaa', lineSpacing: 5 };
        const heading = { fontSize: '15px', color: '#00ff00' };
        const keyboard = this.add.text(20, 74, CONTROLS.join('\n'), style);
        const padHeadingY = keyboard.y + keyboard.height + 24;
        const pad = this.add.text(20, padHeadingY + 26, GAMEPAD_CONTROLS.join('\n'), style);
        const back = this.add.rectangle(0, 0, MENU_DESIGN_W_PX, MENU_DESIGN_H_PX, 0x000000, 1)
            .setOrigin(0).setInteractive();
        back.on('pointerdown', () => this.toggleControlsPanel());
        return this.add.container(0, 0, [
            back,
            this.add.text(20, 48, 'KEYBOARD', heading),
            keyboard,
            this.add.text(20, padHeadingY, 'GAMEPAD / STEAM DECK', heading),
            pad,
            this.add.text(20, MENU_DESIGN_H_PX - 40, 'click or press A to close', { fontSize: '13px', color: '#666666' }),
        ]).setDepth(10).setVisible(false);
    }

    private toggleControlsPanel(): void {
        this.controlsPanel?.setVisible(!this.controlsPanel.visible);
    }

    private createMenuButton(x: number, y: number, label: string, onPress: () => void): Phaser.GameObjects.Text {
        const button = this.add.text(x, y, label, {
            fontSize: '20px',
            color: '#ffffff',
            backgroundColor: '#000000',
            padding: { x: 20, y: 10 },
        }).setOrigin(0.5).setInteractive();

        button.on('pointerdown', () => onPress());
        button.on('pointerover', () => button.setStyle({ backgroundColor: '#00ff00', color: '#000000' }));
        button.on('pointerout', () => button.setStyle({ backgroundColor: '#000000', color: '#ffffff' }));
        return button;
    }

    // ── Gamepad cursor ─────────────────────────────────────────────────────

    private setupPadCursor(): void {
        this.padCursor = 0;
        this.padCursorShown = false;
        this.stickStepTaken = false;
        this.padCursorFrame = this.add.graphics();
        this.input.gamepad?.on('down', this.onPadButtonDown);
        this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
            this.input.gamepad?.off('down', this.onPadButtonDown);
        });
    }

    private onPadButtonDown = (_pad: Phaser.Input.Gamepad.Gamepad, button: Phaser.Input.Gamepad.Button) => {
        if (button.index === PAD.UP) this.movePadCursor(-1);
        else if (button.index === PAD.DOWN) this.movePadCursor(1);
        else if (button.index === PAD.A) this.pressPadItem();
    };

    private movePadCursor(step: 1 | -1): void {
        if (this.padCursorShown) {
            this.padCursor = Phaser.Math.Wrap(this.padCursor + step, 0, this.padItems.length);
        }
        this.drawPadCursor();
    }

    private pressPadItem(): void {
        if (this.controlsPanel?.visible) {
            this.toggleControlsPanel();
            return;
        }
        if (!this.padCursorShown) {
            this.drawPadCursor();
            return;
        }
        this.padItems[this.padCursor].emit('pointerdown');
    }

    private drawPadCursor(): void {
        this.padCursorShown = true;
        const bounds = this.padItems[this.padCursor].getBounds();
        this.padCursorFrame?.clear()
            .lineStyle(2, 0x00ff00)
            .strokeRect(
                bounds.x - PAD_CURSOR_MARGIN_PX,
                bounds.y - PAD_CURSOR_MARGIN_PX,
                bounds.width + PAD_CURSOR_MARGIN_PX * 2,
                bounds.height + PAD_CURSOR_MARGIN_PX * 2,
            );
    }

    // The stick steps once per push, like the D-pad: it has to come back to centre
    // before it can step again, or the cursor would run away at frame rate.
    update(): void {
        let deflection = 0;
        for (const pad of this.input.gamepad?.getAll() ?? []) {
            if (Math.abs(pad.leftStick.y) > Math.abs(deflection)) deflection = pad.leftStick.y;
        }
        if (Math.abs(deflection) < gamepadSettings.MENU_STICK_THRESHOLD) {
            this.stickStepTaken = false;
        } else if (!this.stickStepTaken) {
            this.stickStepTaken = true;
            this.movePadCursor(deflection > 0 ? 1 : -1);
        }
    }

    // GitHub wordmark in the bottom-right corner, opening the repo in a new tab.
    private createRepoLink(): void {
        const margin = 16;
        const logoHeight = 28;
        const logo = this.add.image(MENU_DESIGN_W_PX - margin, MENU_DESIGN_H_PX - margin, 'github_logo')
            .setOrigin(1, 1)
            .setInteractive({ useHandCursor: true });
        logo.setScale(logoHeight / logo.height);

        logo.on('pointerdown', () => window.open(REPO_URL, '_blank', 'noopener'));
        logo.on('pointerover', () => logo.setAlpha(1));
        logo.on('pointerout', () => logo.setAlpha(0.7));
        logo.setAlpha(0.7);
    }

    private createCampaignButton(x: number, y: number, label: string, sceneKey: string, fontPx = 20): Phaser.GameObjects.Text {
        const button = this.add.text(x, y, label, {
            fontSize: `${fontPx}px`,
            color: '#ffffff',
            backgroundColor: '#000000',
            padding: { x: 16, y: 4 },
        }).setOrigin(0.5).setInteractive();

        button.on('pointerdown', () => this.scene.start(sceneKey, { difficulty: this.difficulty }));
        button.on('pointerover', () => button.setStyle({ backgroundColor: '#00ff00', color: '#000000' }));
        button.on('pointerout', () => button.setStyle({ backgroundColor: '#000000', color: '#ffffff' }));
        return button;
    }

    private refreshDifficultyLine(): void {
        this.difficultyLine?.setText(`DIFFICULTY  < ${this.difficulty.toUpperCase()} >`);
    }

    private refreshScenarioButtons(): void {
        this.scenarioButtons.forEach(button => {
            const isSelected = button.getData('key') === this.selected;
            button.setStyle({
                backgroundColor: isSelected ? '#00ff00' : '#000000',
                color: isSelected ? '#000000' : '#ffffff',
            });
        });
    }
}
