import Phaser from "phaser";
import StartMenu from "./scenes/startMenu";
import MenuBackdrop from "./scenes/menuBackdrop";
import Game from "./scenes/game";
import Level1 from "./scenes/level1";
import Level2 from "./scenes/level2";
import Level3 from "./scenes/level3";
import OneOnOne from "./scenes/oneOnOne";
import Blind from "./scenes/blind";
import Escort from "./scenes/escort";
import Scree from "./scenes/scree";
import TheDoor from "./scenes/theDoor";
import Phantom from "./scenes/phantom";

const debugConfig = import.meta.env.DEV ? {
  showBody: true,
  showStaticBody: true,
  showVelocity: true,
  velocityColor: 0x00aeef,
  showCollisions: true,
  collisionColor: 0xf5950c,
  renderFill: false,
  renderLine: true,
  lineColor: 0x28de19,
  lineOpacity: 1,
  lineThickness: 1
} : false;

const config = {
  type: Phaser.AUTO,
  scene: [StartMenu, MenuBackdrop, Game, Level1, Level2, Level3, OneOnOne, Blind, Escort, Scree, TheDoor, Phantom],
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: window.innerWidth,
    height: window.innerHeight
  },
  input: {
    gamepad: true
  },
  physics: {
    default: 'matter',
    matter: {
      gravity: { x: 0, y: 0 },
      debug: debugConfig
    }
  },
};

const game = new Phaser.Game(config);

// DEV-only: expose the game instance for debugging/automation from the console,
// and install the in-game test runner (window.runRadarTests(), ?tests). Imported
// lazily so the tests and their scene stay out of a production build.
if (import.meta.env.DEV) {
  (window as unknown as { game?: Phaser.Game }).game = game;
  import('./tests/bootstrap').then(({ installTestHooks }) => installTestHooks(game));
}
