import Phaser from 'phaser';
import { Radar } from '../systems/radar';
import { EngineeringLog } from '../data/engineeringLog';
import { Track } from '../data/track';
import { ENGINEERING_CONSOLE_CONTACT_LINES, ENGINEERING_CONSOLE_LINES } from '../data/radarGameSettings';

// Key that toggles the console. Free in every scene (the player's keys are
// A D E R T Q 1 2 3 J I F X W S SPACE ESC; the scenes take M B C ENTER).
const TOGGLE_KEY = 'keydown-G';

// Distance from the screen's top-right corner, in screen px, and the wrapped
// width of the panel.
const MARGIN_PX = 12;
const TOP_PX = 56;
const PANEL_WIDTH_PX = 440;
const DEPTH = 1002;

// Signal bars: one block per this much signal, capped.
const BAR_STEP = 0.5;
const BAR_MAX = 10;

// ENGINEERING MODE: a side console narrating the radar's own decisions as the
// budgets they were made on ("return 3.2 × notch 0.34 ÷ CFAR 1.88 → rejected,
// clutter-like"), and, under it, the page of the designated (else the
// locked) contact: signal per dwell, confidence build-up, what the tracker
// decided each time. It explains the picture the scope draws; it changes
// nothing in it.
//
// Off by default. While off it costs nothing: no Text exists (it is created
// the first time the console is switched on), update() returns at once, and
// it listens to the radar not at all — the narration is read out of the
// radar's EngineeringLog, which the player's radar keeps for the post-mortem
// anyway. Switching on touches Radar.getEngineeringLog(), which on a radar
// that had none starts the narration from that moment.
//
// Construct with `new EngineeringConsole(scene, radar)`; it drives itself from
// the scene's post-update and cleans itself up at scene shutdown. update() and
// destroy() are public for a caller that would rather drive it by hand.
export class EngineeringConsole {
    private text: Phaser.GameObjects.Text | null = null;
    private on = false;
    private lastRevision = -1;
    private lastContactSignature = '';
    private lastShown = '';

    private readonly onToggle = (): void => this.setEnabled(!this.on);
    private readonly onPostUpdate = (): void => this.update();
    private readonly onShutdown = (): void => this.destroy();

    constructor(private readonly scene: Phaser.Scene, private readonly radar: Radar) {
        scene.input.keyboard?.on(TOGGLE_KEY, this.onToggle);
        scene.events.on(Phaser.Scenes.Events.POST_UPDATE, this.onPostUpdate);
        scene.events.once(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown);
    }

    isEnabled(): boolean {
        return this.on;
    }

    setEnabled(on: boolean): void {
        if (on === this.on) return;
        this.on = on;
        if (on) {
            this.radar.getEngineeringLog();
            if (!this.text) this.text = this.createText();
            this.lastRevision = -1;
        }
        this.text?.setVisible(on);
        if (on) this.update();
    }

    update(): void {
        if (!this.on || !this.text) return;
        const log = this.radar.getEngineeringLog();
        const contact = this.radar.designatedTrack() ?? this.radar.getSttTrack();
        const signature = contactSignature(contact);
        // Rewrite the text only when the narration or the contact moved: a
        // Text re-rasterises its whole canvas on every setText.
        if (log.revision() !== this.lastRevision || signature !== this.lastContactSignature) {
            this.lastRevision = log.revision();
            this.lastContactSignature = signature;
            const shown = this.compose(log, contact);
            if (shown !== this.lastShown) {
                this.lastShown = shown;
                this.text.setText(shown);
            }
        }
        this.pin(this.text);
    }

    destroy(): void {
        this.scene.input.keyboard?.off(TOGGLE_KEY, this.onToggle);
        this.scene.events.off(Phaser.Scenes.Events.POST_UPDATE, this.onPostUpdate);
        this.scene.events.off(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown);
        this.text?.destroy();
        this.text = null;
        this.on = false;
    }

    private createText(): Phaser.GameObjects.Text {
        return this.scene.add.text(0, 0, '', {
            font: '11px Courier',
            color: '#7CFC9A',
            backgroundColor: 'rgba(0, 12, 6, 0.62)',
            padding: { x: 6, y: 4 },
            wordWrap: { width: PANEL_WIDTH_PX },
        }).setScrollFactor(0).setDepth(DEPTH).setOrigin(1, 0);
    }

    // Keep the panel in the true top-right corner at any camera zoom. A
    // scroll-factor-0 object is still scaled about the camera's centre by the
    // zoom, so the screen position (sx, sy) must be placed at the local
    // coordinate that maps back to it — see InterfaceRenderer.positionRwr —
    // and the panel is scaled by 1/zoom so its glyphs keep one size on screen.
    private pin(text: Phaser.GameObjects.Text): void {
        const cam = this.scene.cameras.main;
        const centreX = cam.width * cam.originX;
        const centreY = cam.height * cam.originY;
        const localX = (cam.width - MARGIN_PX - centreX) / cam.zoom + centreX;
        const localY = (TOP_PX - centreY) / cam.zoom + centreY;
        text.setScale(1 / cam.zoom).setPosition(localX, localY);
    }

    private compose(log: EngineeringLog, contact: Track | null): string {
        const lines = ['ENGINEERING  [G] off'];
        const events = log.recent(ENGINEERING_CONSOLE_LINES);
        if (events.length === 0) lines.push('(nothing decided yet)');
        const now = this.scene.time.now;
        for (const e of events) {
            lines.push(`${formatAge(now - e.at)} ${tag(e.source)} ${e.text}`);
        }
        if (contact) lines.push('', ...contactPage(contact));
        return lines.join('\n');
    }
}

function tag(source: string): string {
    return source.slice(0, 3).toUpperCase();
}

function formatAge(ms: number): string {
    return `-${(Math.max(0, ms) / 1000).toFixed(1)}s`.padStart(7);
}

// What the contact page's text depends on: the track and the last dwell.
function contactSignature(track: Track | null): string {
    if (!track) return '';
    const log = track.scanLog;
    return `${track.id}:${track.age}:${track.confidence.toFixed(3)}:${log ? log.length : 0}:${log && log.length > 0 ? log[log.length - 1].scan : 0}`;
}

// The designated contact's detection history, newest last: signal per dwell,
// the confidence it built, and what the tracker decided.
function contactPage(track: Track): string[] {
    const lines = [
        `CONTACT #${track.id}  ${Math.round(track.dist)} px  age ${track.age}  confidence ${track.confidence.toFixed(2)}`
        + (track.friendly ? '  FRIEND' : ''),
    ];
    const log = track.scanLog ?? [];
    if (log.length === 0) lines.push('(no dwell history yet)');
    for (const e of log.slice(-ENGINEERING_CONSOLE_CONTACT_LINES)) {
        const bar = e.signal === null ? '' : '█'.repeat(Math.min(BAR_MAX, Math.round(e.signal / BAR_STEP)));
        const signal = e.signal === null ? '  --- ' : e.signal.toFixed(2).padStart(6);
        lines.push(`${String(e.scan).padStart(5)} ${e.outcome.padEnd(7)}${signal} conf ${e.confidence.toFixed(2)} ${bar}${e.note ? ' ' + e.note : ''}`);
    }
    return lines;
}
