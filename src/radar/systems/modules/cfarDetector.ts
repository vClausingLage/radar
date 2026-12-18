import type { ChaffCloud } from '../../../entities/decoy';
import Phaser from 'phaser';
import { RadarReturn } from '../../data/radarReturn';
import {
  CFAR_REFERENCE_CELLS,
  CFAR_THRESHOLD_FACTOR,
  CLUTTER_CELL_PX,
  CLUTTER_CHAFF_DENSITY,
  CLUTTER_SAMPLE_TTL_MS,
  MTI_ACTIVATION_DENSITY,
  RADAR_FALSE_ALARM_RATE,
} from '../../data/radarGameSettings';
import type { GasVolume } from '../../data/types';
import { dopplerNotchGain, gasClutterAt } from '../../data/signalPath';

type ClutterCell = { density: number; at: number };

// Ground and volume clutter, and the adaptive (CFAR — constant false alarm
// rate) threshold it forces. Real clutter is not a flat noise floor: it is
// unwanted energy bouncing off terrain and gas, concentrated wherever those
// actually are, so a target sitting against a rock or inside a cloud has to
// be pulled out against a floor raised right there, not the one everywhere
// else. This module does not detect anything itself — it only answers "how
// loud is it around here" — which Receiver.processHits folds into the signal
// budget as a reduction in effective SNR ahead of the usual Pfa-based test.
//
// Clutter is logged in world-space cells rather than range/bearing-from-radar
// ones: a rock is a property of that patch of space, not of the antenna's
// momentary view of it, and this radar's own position moves. A fixed cell
// size is a simplification against the anisotropic resolution cell ship
// returns otherwise use (data/signalPath.ts sameResolutionCell) — clutter
// does not need to track exactly how far the beam that logged it could
// resolve, only roughly where it is.
export class CfarDetector {
  private gas: GasVolume[] = [];

  setGasVolumes(volumes: GasVolume[]): void {
    this.gas = volumes;
  }

  // Track a lit cloud separately so its initial density cannot persist for
  // another terrain TTL after it disperses.
  private readonly chaff = new Map<string, Set<ChaffCloud>>();

  addChaff(point: { x: number; y: number }, cloud: ChaffCloud): void {
    const key = this.key(point.x, point.y);
    let sources = this.chaff.get(key);
    if (!sources) this.chaff.set(key, sources = new Set());
    sources.add(cloud);
  }

  private cells: Map<string, ClutterCell> = new Map();

  private key(x: number, y: number): string {
    return `${Math.floor(x / CLUTTER_CELL_PX)},${Math.floor(y / CLUTTER_CELL_PX)}`;
  }

  // Log (or refresh) a clutter return at a world point — a terrain hit, or a
  // sample along a gas volume's spine. Not additive across sweeps: a rock is
  // the same rock every pass, not louder for being swept again, so a fresh
  // sample only raises what is logged there if it is actually stronger, and
  // otherwise just keeps the existing one from ageing out.
  addClutter(point: { x: number; y: number }, density: number, now: number): void {
    const k = this.key(point.x, point.y);
    const existing = this.cells.get(k);
    if (!existing || now - existing.at > CLUTTER_SAMPLE_TTL_MS) {
      this.cells.set(k, { density, at: now });
    } else {
      existing.density = Math.max(existing.density, density);
      existing.at = now;
    }
  }

  // Drop clutter whose source has moved on — gas drifting off, terrain the
  // beam has not swept in a while.
  tick(now: number): void {
    for (const [key, sources] of this.chaff) {
      for (const cloud of sources) if (cloud.density <= 0) sources.delete(cloud);
      if (!sources.size) this.chaff.delete(key);
    }
    for (const [k, cell] of this.cells) {
      if (now - cell.at > CLUTTER_SAMPLE_TTL_MS) this.cells.delete(k);
    }
  }

  // CFAR cell-averaging: the mean density across a square reference window
  // of CFAR_REFERENCE_CELLS cells on a side around `point`, excluding the
  // cell under test itself — the guard cell, so a target's own return cannot
  // inflate the very threshold it is about to be measured against, the way a
  // real CFAR detector's guard cells keep the target's own energy out of its
  // own noise estimate.
  private localDensity(point: { x: number; y: number }, now: number): number {
    const cx = Math.floor(point.x / CLUTTER_CELL_PX);
    const cy = Math.floor(point.y / CLUTTER_CELL_PX);
    const half = Math.floor(CFAR_REFERENCE_CELLS / 2);
    let sum = 0;
    let count = 0;

    for (let dx = -half; dx <= half; dx++) {
      for (let dy = -half; dy <= half; dy++) {
        if (dx === 0 && dy === 0) continue;
        count++;
        sum += this.densityAt(`${cx + dx},${cy + dy}`, now);
      }
    }

    return count > 0 ? sum / count : 0;
  }

  // Multiplier on the noise floor a return at `point` is tested against — 1
  // with nothing nearby, growing with the clutter logged around it. Receiver
  // divides a hit's signal by this before the normal detection test.
  noiseFloorMultiplier(point: { x: number; y: number }, now: number): number {
    // Diffuse gas raises the noise floor, but does not behave like a
    // stationary rock and switch the zero-Doppler notch on by itself.
    return 1 + CFAR_THRESHOLD_FACTOR * (this.localDensity(point, now) + gasClutterAt(point, this.gas));
  }

  // The raw mean clutter density around `point`, without the threshold
  // factor — the detector's own answer to "is there clutter here at all".
  // The tracking computer's MTI gate asks this in density units, not as a
  // floor multiplier: the notch cares whether the echo sits in significant
  // clutter, not how many times the amplitude test would raise the bar.
  clutterDensity(point: { x: number; y: number }, now: number): number {
    return this.localDensity(point, now);
  }

  // The Doppler clutter filter's pass fraction for an echo at `point` moving
  // at `radialSpeed` (px per physics step, along the line of sight). The
  // filter is only switched into a cell the map says holds clutter — at the
  // same density the MTI gate wakes at — because a notch costs whatever
  // happens to sit at zero radial speed, and in clear space there is no
  // clutter there to be worth that. Where it is in, the notch
  // (signalPath.dopplerNotchGain) takes a hull flying across the beam down
  // with the rock, gas or chaff it is hiding among.
  //
  // The switch reads the clutter map at the echo's own cell as well as the
  // CFAR window around it. The window leaves the cell under test out so a
  // target cannot raise its own threshold, but that guard has no business
  // here: only clutter (rock, gas, chaff) is ever logged into the map, never
  // a hull, so a cell's own entry is exactly what a clutter-map MTI keys on —
  // and a small patch of clutter, a fresh chaff cloud above all, may fill
  // that one cell and little around it.
  notchGain(point: { x: number; y: number }, radialSpeed: number, now: number): number {
    const density = Math.max(this.cellDensity(point, now), this.localDensity(point, now));
    if (density < MTI_ACTIVATION_DENSITY) return 1;
    return dopplerNotchGain(radialSpeed);
  }

  // What the clutter map holds for the one cell `point` lies in, 0 if
  // nothing live is logged there.
  private cellDensity(point: { x: number; y: number }, now: number): number {
    return this.densityAt(this.key(point.x, point.y), now);
  }

  private densityAt(key: string, now: number): number {
    const cell = this.cells.get(key);
    let density = cell && now - cell.at <= CLUTTER_SAMPLE_TTL_MS ? cell.density : 0;
    const sources = this.chaff.get(key);
    if (sources) {
      for (const cloud of sources) density = Math.max(density, CLUTTER_CHAFF_DENSITY * cloud.density);
    }
    return density;
  }

  // Thermal false alarm: the receiver's own noise can cross the detection
  // threshold with nothing in the cell at all (see detectionProbability in
  // data/signalPath.ts — its floor is exactly this chance, RADAR_PFA). This
  // roll *is* the Pfa event, so the fabricated point does not go through the
  // signal budget a second time — the caller appends it to the decided
  // returns rather than to the hits still waiting on the energy budget. Its
  // range is drawn uniformly along the ray's traced reach rather than
  // weighted toward the near end the way a real echo is: that is the tell
  // that separates a noise spike from a reflection, a genuine return thins
  // out with distance and receiver noise does not.
  //
  // The same CFAR threshold applies to noise as to echoes: the raised floor
  // near clutter suppresses noise spikes there exactly as it suppresses weak
  // target returns, so the roll is divided by the same floor multiplier the
  // real hits are judged against. Without this the threshold would be higher
  // only for echoes — and noise would be *most* believable exactly where a
  // real set declares nothing, which is backwards: clutter residue is the
  // reason a real CFAR detector raises its threshold in the first place.
  rollFalseAlarm(
    ownerPos: { x: number; y: number },
    bearingDeg: number,
    reachPx: number,
    now: number,
    rateFactor: number = 1,
  ): RadarReturn | null {
    const range = Math.random() * reachPx;
    const rad = Phaser.Math.DegToRad(bearingDeg);
    const point = new Phaser.Math.Vector2(
      ownerPos.x + Math.cos(rad) * range,
      ownerPos.y + Math.sin(rad) * range,
    );
    // `rateFactor` scales the thermal rate (Radar.setFalseAlarmFactor: a scene
    // whose lesson is the false alarm turns the detector's threshold down).
    // Factor 1 multiplies by exactly 1, so the draw and the comparison are
    // bit-for-bit the standard detector's.
    if (Math.random() >= RADAR_FALSE_ALARM_RATE * rateFactor / this.noiseFloorMultiplier(point, now)) {
      return null;
    }
    return {
      point,
      range,
      angle: bearingDeg,
      // A noise spike that cleared the threshold carries exactly the floor it
      // cleared — no amplitude structure for the tracking computer's weighted
      // centroid to read anything into.
      signal: 1,
    };
  }
}
