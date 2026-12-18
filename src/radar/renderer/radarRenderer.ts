import Phaser from "phaser";
import { Track, iffStateOf } from "../../radar/data/track";
import { Loadout } from "../data/types";

import type { LaunchEnvelope } from "../systems/modules/launchEnvelope";
import { Pulse } from "../systems/modules/emitter";
import { Vector2 } from "../../types";
import {
  DATALINK_COLOR,
  INTERCEPTED_NET_COLOR,
  IFF_FRIENDLY_COLOR,
  IFF_MARK_RING_RADIUS_PX,
  IFF_UNKNOWN_COLOR,
  IRST_COLOR,
  IRST_LINE_INNER_FRACTION,
  IRST_LOCK_TICK_PX,
  JAMMER_CONE_DEG,
  MISSILE_RANGE_CAP_LENGTH_PX,
  RADAR_CONTACT_MARKER_SIZE_PX,
  RADAR_TRACK_HISTORY_DOT_RADIUS_PX,
  RADAR_TRACK_VECTOR_LENGTH_PX,
  VIM220_WAYPOINT_MARKER_RADIUS_PX,
  VIM220_WAYPOINT_MARKER_SIDES,
} from "../data/radarGameSettings";
import { JammerHudStatus } from "../systems/modules/jammer";
import type { IrstContact, IrstLock } from "../systems/modules/irst";

// ── Track velocity vector (scope marks) ─────────────────────────────────────
// A track reports its speed in px per *update*: per sweep in RWS (60 frames) and
// TWS (45), per frame in STT. The vector is drawn in one unit for all of them,
// px per RWS sweep (60 deg at 1 deg a frame).
// Length is that speed times a lookahead scale (a cruiser's ~6 px per sweep
// draws as roughly the old fixed 20 px), kept inside a legible band: long
// enough to see a slow contact's heading, short enough that a fast one does not
// draw across the scope. These belong in
// radarGameSettings.ts beside RADAR_TRACK_VECTOR_LENGTH_PX once that file is
// free to take them.
const TRACK_VECTOR_PX_PER_SWEEP_PX = 3.5;
const TRACK_VECTOR_MIN_PX = 6;
const TRACK_VECTOR_MAX_PX = 60;
const FRAMES_PER_RWS_SWEEP = 60;
// A track whose confidence has not climbed past its first two gains is as
// likely a false alarm as a ship, and its fitted speed is the noise of a short
// baseline: it keeps the fixed-length stub, not a length that claims a speed.
const TRACK_VECTOR_CONFIRMED_CONFIDENCE = 0.6;

// One frame of the scope's static picture: the cone, its readouts and the
// weapons overlay the radar asks to be drawn around its returns. Optional
// fields default to "nothing to show" (no pulse, no STT, no standby, ...).
export type RadarRendererFrame = {
  graphics: Phaser.GameObjects.Graphics;
  radarPosition: Vector2;
  radarRange: number;
  scanStartAngle: number;
  scanEndAngle: number;
  loadout: Loadout;
  vim220Waypoints: Vector2[];
  pulse?: Pulse;
  sttMode?: boolean;
  // 0 once the last-fired VIM-220's own seeker is up ("RADAR ACTIVE"), null
  // when none is in flight. The seeker arms by closing range, so there is no
  // countdown to show.
  vim220TimeToActive?: number | null;
  missileRange?: number | null;
  envelope?: LaunchEnvelope | null;
  jammerStatus?: JammerHudStatus | null;
  vim220WaypointAlpha?: number;
  // Transmitter silent (EMCON, IRST): the range readout is replaced by this
  // label - 'RDR STDBY', or 'IRST' while the heat sensor has the scope.
  standbyLabel?: string | null;
  iffHint?: boolean;
};

export class RadarRenderer {

  private rangeText: Phaser.GameObjects.Text | undefined;
  private iffHintShown = false;
  private activeLoadout: Phaser.GameObjects.Text | undefined;
  // Jammer status readout, pinned to the left (start-angle) edge of the cone.
  private jammerText: Phaser.GameObjects.Text | undefined;
  private scene: Phaser.Scene | null = null;

  setScene(scene: Phaser.Scene) {
    this.scene = scene;
  }

  // The sweep line, drawn only as far as the scope's own range ring. The pulse
  // itself reaches further (see Emitter), but the display is a display: what it
  // shows beyond its rated range is nothing, so the line is clipped to it
  // rather than running off past the cone it is drawn inside.
  private renderPulse(
    graphics: Phaser.GameObjects.Graphics,
    pulse: Pulse,
    radarRange: number,
    sttMode = false,
  ): void {
    const rad = Phaser.Math.DegToRad(pulse.direction);
    graphics.lineStyle(1, sttMode ? 0xff0000 : 0x00ff00, 0.5);
    graphics.lineBetween(
      pulse.line.x1,
      pulse.line.y1,
      pulse.line.x1 + Math.cos(rad) * radarRange,
      pulse.line.y1 + Math.sin(rad) * radarRange,
    );
  }

  // Whether the IFF indicator is on the range readout right now.
  isIffHintShown(): boolean {
    return this.iffHintShown;
  }

  private renderRadarScanInterface(frame: RadarRendererFrame): void {
    const {
      graphics, radarPosition, radarRange,
      scanStartAngle: startAngle, scanEndAngle: endAngle,
      loadout,
      vim220Waypoints = [],
      vim220TimeToActive = null,
      jammerStatus = null,
      vim220WaypointAlpha = 1,
      standbyLabel = null,
      iffHint = false,
    } = frame;
    const endX = radarPosition.x + radarRange * Math.cos(Phaser.Math.DegToRad(endAngle));
    const endY = radarPosition.y + radarRange * Math.sin(Phaser.Math.DegToRad(endAngle));

    if (!this.activeLoadout && this.scene) {
        this.activeLoadout = this.scene.add.text(endX, endY, "\n\n\n No Active Missile", { color: '#00ff00' }).setRotation(Phaser.Math.DegToRad(endAngle + 90));
    }
    if (!this.rangeText && this.scene) {
        this.rangeText = this.scene.add.text(endX, endY, '', { color: '#00ff00' }).setRotation(Phaser.Math.DegToRad(endAngle + 90));
    }
    if (this.rangeText) {
        // Transmitter off: the range readout doesn't mean anything, so it's
        // replaced by a standby indicator rather than a stale/zero range.
        if (standbyLabel) {
            this.rangeText.setText(`\n ${standbyLabel}`);
            this.rangeText.setColor('#ffff00');
        } else {
            this.rangeText.setText(`\n ${radarRange}`);
            this.rangeText.setColor('#00ff00');
        }
    }

    graphics.lineStyle(1, 0x00ff00, 0.5);
    const startX = radarPosition.x + radarRange * Math.cos(Phaser.Math.DegToRad(startAngle));
    const startY = radarPosition.y + radarRange * Math.sin(Phaser.Math.DegToRad(startAngle));
    graphics.lineBetween(radarPosition.x, radarPosition.y, startX, startY);
    
    graphics.lineBetween(radarPosition.x, radarPosition.y, endX, endY);
    // Draw arc
    graphics.beginPath();
    graphics.arc(radarPosition.x, radarPosition.y, radarRange, Phaser.Math.DegToRad(startAngle), Phaser.Math.DegToRad(endAngle), false);
    graphics.strokePath();

    if (this.rangeText) {
      this.rangeText.setPosition(endX, endY);
      this.rangeText.setRotation(Phaser.Math.DegToRad(endAngle + 90));
    }
    if (this.activeLoadout) {
      this.activeLoadout.setPosition(endX, endY);
      this.activeLoadout.setRotation(Phaser.Math.DegToRad(endAngle + 90));
    }
    if (loadout) {
      let loadoutText = '';
      for (const missileType in loadout) {
        const missileData = loadout[missileType as keyof Loadout];
        if (missileData.active) {
          loadoutText += `${missileType}\n ${missileData.load} `;
        }
      }
      if (frame.missileRange != null) loadoutText += ` MAX ${Math.round(frame.missileRange)}`;
      if (frame.envelope) {
        const { range, time, noEscapeRange, insideNoEscape } = frame.envelope;
        const status = time === null ? 'NO SOL' : `TTI ${time.toFixed(1)}s`;
        loadoutText += `\n EST ${Math.round(range)}  ${status}`;
        if (noEscapeRange !== null) {
          loadoutText += `\n NEZ ${Math.round(noEscapeRange)}  ${insideNoEscape ? "IN" : "OUT"}`;
        }
      }
      if (vim220TimeToActive === 0) loadoutText += `\n RADAR ACTIVE`;
      if (this.activeLoadout) {
        this.activeLoadout.setText(`\n\n\n ${loadoutText}`);
      }
    } else {
      if (this.activeLoadout) {
        this.activeLoadout.setText(`\n\n\n No Active Missile`);
      }
    }

    // Jammer status on the left (start-angle) cone edge, mirroring the loadout
    // readout on the right edge.
    if (jammerStatus) {
      if (!this.jammerText && this.scene) {
        // Right-aligned origin (1, 0) so the label grows outward — to the left
        // of the start edge — instead of back into the cone interior.
        this.jammerText = this.scene.add.text(startX, startY, '', { color: jammerStatus.color }).setOrigin(1, 0);
      }
      if (this.jammerText) {
        // The IFF indicator rides under the jammer label, one line clear of it.
        // One Text object, not two: it shares the label's anchor and colour.
        this.iffHintShown = iffHint && !standbyLabel;
        this.jammerText.setText(`\n ${jammerStatus.label} ${this.iffHintShown ? '\n\n IFF [I] ' : ''}`);
        this.jammerText.setColor(jammerStatus.color);
        // Anchor to the start-edge tip and rotate tangent to the arc, mirroring
        // the loadout readout on the end edge. This tracks the cone at any
        // orientation, unlike a fixed pixel offset.
        this.jammerText.setPosition(startX, startY);
        this.jammerText.setRotation(Phaser.Math.DegToRad(startAngle + 90));
      }
    }

    this.renderVim220Waypoints(graphics, vim220Waypoints, vim220WaypointAlpha);
  }


  private renderVim220Waypoints(graphics: Phaser.GameObjects.Graphics, waypoints: Vector2[], alpha = 1): void {
    if (waypoints.length === 0 || alpha <= 0) return;

    // Direction leg between WP1 (steer-to) and WP2 (direction point).
    if (waypoints.length >= 2) {
      graphics.lineStyle(1, 0xffff00, 0.6 * alpha);
      graphics.lineBetween(waypoints[0].x, waypoints[0].y, waypoints[1].x, waypoints[1].y);
    }

    graphics.fillStyle(0xffff00, alpha);
    waypoints.forEach((point) => {
      this.fillPentagon(graphics, point.x, point.y, VIM220_WAYPOINT_MARKER_RADIUS_PX);
    });
  }

  // Draw a small filled pentagon centred on (cx, cy), pointing up.
  private fillPentagon(graphics: Phaser.GameObjects.Graphics, cx: number, cy: number, radius: number): void {
    const points: Phaser.Math.Vector2[] = [];
    for (let i = 0; i < VIM220_WAYPOINT_MARKER_SIDES; i++) {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / VIM220_WAYPOINT_MARKER_SIDES;
      points.push(new Phaser.Math.Vector2(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius));
    }
    graphics.fillPoints(points, true);
  }

  // Jamming cone projected ahead of the ship while its jammer is active. Drawn
  // as a translucent red wedge so the player can see the spoofing coverage.
  renderJammerCone(
    graphics: Phaser.GameObjects.Graphics,
    position: Vector2,
    facingDeg: number,
    range: number,
  ): void {
    const half = JAMMER_CONE_DEG / 2;
    const startRad = Phaser.Math.DegToRad(facingDeg - half);
    const endRad = Phaser.Math.DegToRad(facingDeg + half);

    graphics.fillStyle(0xff0000, 0.12);
    graphics.beginPath();
    graphics.moveTo(position.x, position.y);
    graphics.lineTo(position.x + Math.cos(startRad) * range, position.y + Math.sin(startRad) * range);
    graphics.arc(position.x, position.y, range, startRad, endRad, false);
    graphics.closePath();
    graphics.fillPath();
  }

  // The IRST picture: every search contact as a faint bearing line across the
  // scope, the lock as a solid one ending in a tick outside the ring. Lines,
  // not marks - a passive sensor knows the direction of the heat, not how far
  // away it is, so the only honest thing to draw is the whole line it lies on.
  renderIrst(
    graphics: Phaser.GameObjects.Graphics,
    position: Vector2,
    contacts: IrstContact[],
    lock: IrstLock | null,
    range: number,
  ): void {
    const inner = range * IRST_LINE_INNER_FRACTION;
    const line = (bearingDeg: number, from: number, to: number) => {
      const rad = Phaser.Math.DegToRad(bearingDeg);
      graphics.lineBetween(
        position.x + Math.cos(rad) * from, position.y + Math.sin(rad) * from,
        position.x + Math.cos(rad) * to, position.y + Math.sin(rad) * to,
      );
    };
    for (const c of contacts) {
      graphics.lineStyle(1, IRST_COLOR, c.missedScans === 0 ? 0.35 : 0.15);
      line(c.bearingDeg, inner, range);
    }
    if (lock) {
      graphics.lineStyle(2, IRST_COLOR, 0.9);
      line(lock.bearingDeg, inner, range + IRST_LOCK_TICK_PX);
      line(lock.bearingDeg - 2, range, range + IRST_LOCK_TICK_PX);
      line(lock.bearingDeg + 2, range, range + IRST_LOCK_TICK_PX);
    }
  }

  // Onboard-seeker cone for a VIM-220 whose active radar has gone live. Drawn
  // like the ship's radar cone (two edge lines + a bounding arc) but stripped
  // of every readout — purely a visual reference for what the missile can
  // currently "see".
  renderMissileSeekerCone(
    graphics: Phaser.GameObjects.Graphics,
    position: Vector2,
    headingDeg: number,
    range: number,
    halfAngleDeg: number,
  ): void {
    const startRad = Phaser.Math.DegToRad(headingDeg - halfAngleDeg);
    const endRad = Phaser.Math.DegToRad(headingDeg + halfAngleDeg);

    graphics.lineStyle(1, 0x000080, 0.4);
    graphics.lineBetween(position.x, position.y, position.x + Math.cos(startRad) * range, position.y + Math.sin(startRad) * range);
    graphics.lineBetween(position.x, position.y, position.x + Math.cos(endRad) * range, position.y + Math.sin(endRad) * range);
    graphics.beginPath();
    graphics.arc(position.x, position.y, range, startRad, endRad, false);
    graphics.strokePath();
  }

  // Past track positions as a trail of small dots that fade with age — oldest
  // (history[0]) dimmest, most recent brightest. Drawn in the track's colour.
  private renderTrackHistory(graphics: Phaser.GameObjects.Graphics, track: Track, color: number): void {
    const { history } = track;
    if (!history || history.length === 0) return;

    for (let i = 0; i < history.length; i++) {
      const alpha = 0.12 + 0.4 * ((i + 1) / history.length);
      graphics.fillStyle(color, alpha);
      graphics.fillCircle(history[i].x, history[i].y, RADAR_TRACK_HISTORY_DOT_RADIUS_PX);
    }
  }

  // The IFF mark round a contact, if it has been interrogated: a ring for a
  // reply, an amber frame for silence. Nothing for a track nobody asked.
  private renderIffMark(graphics: Phaser.GameObjects.Graphics, track: Track): void {
    const { x, y } = track.pos;
    const iff = iffStateOf(track);
    if (iff === 'friendly') {
      graphics.lineStyle(2, IFF_FRIENDLY_COLOR, 1);
      graphics.strokeCircle(x, y, IFF_MARK_RING_RADIUS_PX);
    } else if (iff === 'unknown') {
      graphics.lineStyle(2, IFF_UNKNOWN_COLOR, 1);
      graphics.strokeRect(x - IFF_MARK_RING_RADIUS_PX, y - IFF_MARK_RING_RADIUS_PX,
        IFF_MARK_RING_RADIUS_PX * 2, IFF_MARK_RING_RADIUS_PX * 2);
    }
  }

  // A track on a flight mate's PPLI (the escort): a hollow blue circle with no
  // box, as it is neither a contact nor something to designate.
  renderFriendMarks(graphics: Phaser.GameObjects.Graphics, tracks: readonly Track[]): void {
    graphics.lineStyle(2, IFF_FRIENDLY_COLOR, 1);
    for (const track of tracks) graphics.strokeCircle(track.pos.x, track.pos.y, IFF_MARK_RING_RADIUS_PX);
  }

  // Length of a track's velocity vector. Proportional to its speed only for
  // the pilot's pick (and an STT lock) once confirmed; every other contact
  // keeps the fixed stub, which says "this way" without claiming a speed.
  private static vectorLength(track: Track, proportional: boolean, updateFrames: number): number {
    if (!proportional || track.confidence < TRACK_VECTOR_CONFIRMED_CONFIDENCE) return RADAR_TRACK_VECTOR_LENGTH_PX;
    const perSweep = track.speed * FRAMES_PER_RWS_SWEEP / updateFrames;
    return Phaser.Math.Clamp(perSweep * TRACK_VECTOR_PX_PER_SWEEP_PX, TRACK_VECTOR_MIN_PX, TRACK_VECTOR_MAX_PX);
  }

  renderRwsContacts(graphics: Phaser.GameObjects.Graphics, track: Track, designated = false, sweepFrames = FRAMES_PER_RWS_SWEEP): void {
    const { x, y } = track.pos;
    const halfMarker = RADAR_CONTACT_MARKER_SIZE_PX / 2;

    // An IFF answer recolours the contact: a track that replied is blue with a
    // ring round it, one that was asked and did not is framed amber (unknown
    // - treat as hostile). Un-interrogated stays the plain green search box.
    const iff = iffStateOf(track);
    const color = iff === 'friendly' ? IFF_FRIENDLY_COLOR : 0x00ff00;

    // Fading dot trail of past positions, behind the current marker.
    this.renderTrackHistory(graphics, track, color);

    // Box at track position
    graphics.fillStyle(color, 0.7);
    graphics.fillRect(x - halfMarker, y - halfMarker, RADAR_CONTACT_MARKER_SIZE_PX, RADAR_CONTACT_MARKER_SIZE_PX);
    this.renderIffMark(graphics, track);
    // The pilot's pick: a white bracket round the box, so a shot or a lock
    // that is about to go to it can be read off the scope.
    if (designated) {
      graphics.lineStyle(2, 0xffffff, 1);
      graphics.strokeRect(x - halfMarker - 5, y - halfMarker - 5, RADAR_CONTACT_MARKER_SIZE_PX + 10, RADAR_CONTACT_MARKER_SIZE_PX + 10);
    }

    // Velocity vector line
    if (track.dir && track.speed > 0) {
      const rad = Phaser.Math.DegToRad(track.dir);
      const length = RadarRenderer.vectorLength(track, designated, sweepFrames);
      graphics.lineStyle(2, color, 1);
      graphics.lineBetween(x, y, x + Math.cos(rad) * length, y + Math.sin(rad) * length);
    }
  }

  // ── Datalink (shared support-radar picture) ────────────────────────────
  // A friendly surveillance radar shares its tracks with the player. They are
  // painted in the datalink colour so they read as off-board contacts, distinct
  // from the player's own green returns.

  // Faint coverage ring marking the support radar's 360° reach.
  renderDatalinkCoverage(graphics: Phaser.GameObjects.Graphics, center: Vector2, range: number): void {
    graphics.lineStyle(1, DATALINK_COLOR, 0.12);
    graphics.strokeCircle(center.x, center.y, range);
  }

  // The rotating beam, from the dish out to max range, so the sweep is visible.
  renderDatalinkSweep(graphics: Phaser.GameObjects.Graphics, center: Vector2, bearingDeg: number, range: number): void {
    const rad = Phaser.Math.DegToRad(bearingDeg);
    graphics.lineStyle(1, DATALINK_COLOR, 0.25);
    graphics.lineBetween(center.x, center.y, center.x + Math.cos(rad) * range, center.y + Math.sin(rad) * range);
  }

  // A single shared contact: a hollow datalink-coloured diamond with a velocity
  // vector. Hollow (vs the player's filled boxes) keeps off-board tracks legible
  // even when they overlap the player's own contacts on the same target.
  renderDatalinkContact(graphics: Phaser.GameObjects.Graphics, track: Track): void {
    const { x, y } = track.pos;
    const r = RADAR_CONTACT_MARKER_SIZE_PX / 2;

    this.renderTrackHistory(graphics, track, DATALINK_COLOR);

    graphics.lineStyle(2, DATALINK_COLOR, 0.9);
    graphics.beginPath();
    graphics.moveTo(x, y - r);
    graphics.lineTo(x + r, y);
    graphics.lineTo(x, y + r);
    graphics.lineTo(x - r, y);
    graphics.closePath();
    graphics.strokePath();

    if (track.dir && track.speed > 0) {
      const rad = Phaser.Math.DegToRad(track.dir);
      graphics.lineStyle(2, DATALINK_COLOR, 0.9);
      graphics.lineBetween(x, y, x + Math.cos(rad) * RADAR_TRACK_VECTOR_LENGTH_PX, y + Math.sin(rad) * RADAR_TRACK_VECTOR_LENGTH_PX);
    }
  }

  // A participant read off the enemy's own datalink: a dashed-looking hollow
  // square (four corners) in its own colour, with no vector. It is what they
  // say, not what any radar saw - only an echo under it makes it a ship.
  renderInterceptedParticipant(graphics: Phaser.GameObjects.Graphics, pos: Vector2): void {
    const r = RADAR_CONTACT_MARKER_SIZE_PX;
    const leg = r / 2;
    graphics.lineStyle(2, INTERCEPTED_NET_COLOR, 0.9);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const x = pos.x + sx * r;
        const y = pos.y + sy * r;
        graphics.lineBetween(x, y, x - sx * leg, y);
        graphics.lineBetween(x, y, x, y - sy * leg);
      }
    }
  }

  renderStt(track: Track, graphics: Phaser.GameObjects.Graphics): void {
    const { x, y } = track.pos;
    const halfMarker = RADAR_CONTACT_MARKER_SIZE_PX / 2;

    // Fading dot trail of past positions, behind the current marker.
    this.renderTrackHistory(graphics, track, 0xff0000);

    // Box at track position
    graphics.fillStyle(0xff0000, 0.7);
    graphics.fillRect(x - halfMarker, y - halfMarker, RADAR_CONTACT_MARKER_SIZE_PX, RADAR_CONTACT_MARKER_SIZE_PX);
    this.renderIffMark(graphics, track);

    // Velocity vector line
    if (track.dir && track.speed > 0) {
      const rad = Phaser.Math.DegToRad(track.dir);
      const length = RadarRenderer.vectorLength(track, true, 1);
      graphics.lineStyle(2, 0xff0000, 1);
      graphics.lineBetween(x, y, x + Math.cos(rad) * length, y + Math.sin(rad) * length);
    }
  }

  destroy(): void {
    this.rangeText?.destroy();
    this.activeLoadout?.destroy();
    this.jammerText?.destroy();
    this.rangeText = undefined;
    this.activeLoadout = undefined;
    this.jammerText = undefined;
  }

  update(frame: RadarRendererFrame): void {
    const {
      graphics, radarPosition, radarRange, scanStartAngle, scanEndAngle,
      pulse, sttMode = false, missileRange = null,
    } = frame;

    if (pulse) {
      this.renderPulse(graphics, pulse, radarRange, sttMode);
    }

    if (missileRange !== null) {
      // Direction the ship is facing = midpoint of the scan cone.
      const facing = (scanStartAngle + scanEndAngle) / 2;
      this.renderMissileRange(graphics, radarPosition, facing, missileRange);
    }

    // A bracket on the target bearing marks the estimated launch limit.
    // End ticks point inward, toward the shooter.
    if (frame.envelope) {
      const { bearing, range, time, noEscapeRange, insideNoEscape } = frame.envelope;
      const dx = Math.cos(bearing), dy = Math.sin(bearing);
      const x = radarPosition.x + dx * range, y = radarPosition.y + dy * range;
      graphics.lineStyle(2, time === null ? 0xffb547 : 0x54eaff, 0.95);
      graphics.lineBetween(x - dy * 10, y + dx * 10, x + dy * 10, y - dx * 10);
      for (const sign of [-1, 1]) {
        const endX = x + sign * dy * 10, endY = y - sign * dx * 10;
        graphics.lineBetween(endX, endY, endX - dx * 5, endY - dy * 5);
      }
      // Keep the diamond distinct from the bracket when both limits coincide.
      if (noEscapeRange !== null) {
        const cx = radarPosition.x + dx * noEscapeRange;
        const cy = radarPosition.y + dy * noEscapeRange;
        graphics.lineStyle(2, 0x92ff75, 1);
        graphics.fillStyle(insideNoEscape ? 0x92ff75 : 0x07150e, 1);
        graphics.beginPath();
        graphics.moveTo(cx + dx * 6, cy + dy * 6);
        graphics.lineTo(cx - dy * 5, cy + dx * 5);
        graphics.lineTo(cx - dx * 6, cy - dy * 6);
        graphics.lineTo(cx + dy * 5, cy - dx * 5);
        graphics.closePath();
        graphics.fillPath();
        graphics.strokePath();
      }
    }
    this.renderRadarScanInterface(frame);
  }

  // Green line straight ahead of the ship marking the selected missile's max
  // range, with perpendicular "T" caps at both ends.
  private renderMissileRange(
    graphics: Phaser.GameObjects.Graphics,
    position: Vector2,
    facingDeg: number,
    range: number,
  ): void {
    const rad = Phaser.Math.DegToRad(facingDeg);
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    const endX = position.x + dx * range;
    const endY = position.y + dy * range;

    // Perpendicular unit vector for the end caps.
    const px = -dy;
    const py = dx;
    const cap = MISSILE_RANGE_CAP_LENGTH_PX;

    graphics.lineStyle(1, 0x00ff00, 0.3);
    graphics.lineBetween(position.x, position.y, endX, endY);
    graphics.lineBetween(position.x - px * cap, position.y - py * cap, position.x + px * cap, position.y + py * cap);
    graphics.lineBetween(endX - px * cap, endY - py * cap, endX + px * cap, endY + py * cap);
  }
}
