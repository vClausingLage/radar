import Phaser from 'phaser';
import { BeamHit, HitDecision, RadarReturn, ReceivedSignal } from '../../data/radarReturn';
import { Vector2 } from '../../../types';
import {
  RADAR_BEAM_WIDTH_DEG,
  RADAR_INTEGRATION_GAIN_EXPONENT,
  RADAR_PULSE_LENGTH_PX,
} from '../../data/radarGameSettings';
import { JammerError } from './jammer';
import { GasVolume } from '../../data/types';
import {
  detectionProbability,
  gasTransmission,
  isDetected,
  measurementJitterPx,
  returnSignal,
  sameResolutionCell,
  stcRangePx,
} from '../../data/signalPath';

export class Receiver {
  // Fraction of the pulse's energy that survives the round trip through any gas
  // on this path — out and back, so the one-way transmission counts twice.
  // Handed to processHits as part of the hit, where it goes into the same energy
  // budget as range and cross-section: gas does not block a contact, it costs
  // the return signal strength, and a close enough (or big enough) contact still
  // has the energy to spare.
  gasRoundTrip(
    from: { x: number; y: number },
    to: { x: number; y: number },
    gasVolumes: GasVolume[],
  ): number {
    const oneWay = gasTransmission(from, to, gasVolumes);
    return oneWay * oneWay;
  }

  // Ground-mapping variant: terrain returns never reach the tracking pipeline,
  // so there is no signal budget to fold the loss into — the sample is either
  // painted or it is not, at the odds the surviving energy gives it.
  isAbsorbedByGas(
    from: { x: number; y: number },
    to: { x: number; y: number },
    gasVolumes: GasVolume[],
  ): boolean {
    return Math.random() > this.gasRoundTrip(from, to, gasVolumes);
  }

  // What one reflection brings into this receiver: the energy budget
  // (returnSignal) through the receiver's STC gain ramp (stcRangePx), so a
  // reflector right on top of the antenna arrives no louder than one at the
  // end of the ramp. Every measurement the receiver makes goes through here.
  private echoSignal(rangePx: number, ratedRange: number, hit: BeamHit, gain: number): number {
    return returnSignal(stcRangePx(rangePx), ratedRange, hit.crossSection, hit.transmission, gain);
  }

  // The energy each reflection brought back, one entry per hit, measured
  // before integration, scintillation, CFAR or the detection roll touch it —
  // the same per-hit returnSignal processHits sums, without the decision.
  measure(
    hits: BeamHit[],
    ownerPos: Vector2,
    ratedRange: number,
    gain: number = 1,
  ): ReceivedSignal[] {
    return hits.map(hit => {
      const dx = hit.point.x - ownerPos.x;
      const dy = hit.point.y - ownerPos.y;
      const rangePx = Math.hypot(dx, dy);
      return {
        bearingDeg: Phaser.Math.RadToDeg(Math.atan2(dy, dx)),
        rangePx,
        signal: this.echoSignal(rangePx, ratedRange, hit, gain),
      };
    });
  }

  // The signal strength a dwell's worth of hits represents for the J/S
  // contest with a jammer: the *strongest single integration group's*
  // effective signal — the same grouping, per-hit sum and √N law processHits
  // tests (scintillation and CFAR aside) — because the jammer competes
  // against the one contact the receiver is trying to pull out, not against
  // the sum of every hit on the picture. A whole-buffer sum would let several
  // distinct contacts (or several chaff clouds) gang up and burn through a
  // jammer that genuinely out-powers each of them alone.
  dwellSignal(
    hits: BeamHit[],
    ownerPos: Vector2,
    ratedRange: number,
    gain: number = 1,
  ): number {
    let best = 0;
    for (const group of this.integrationGroups(hits, ownerPos)) {
      let total = 0;
      for (const hit of group) {
        const dx = hit.point.x - ownerPos.x;
        const dy = hit.point.y - ownerPos.y;
        total += this.echoSignal(Math.hypot(dx, dy), ratedRange, hit, gain);
      }
      const effective = total / Math.pow(group.length, RADAR_INTEGRATION_GAIN_EXPONENT);
      if (effective > best) best = effective;
    }
    return best;
  }

  // Turn the reflections the beam found into the returns the radar actually
  // received. `ratedRange` is the range the energy budget is quoted at, not a
  // cutoff: a big contact just past it can still be seen, and a small one
  // inside it can still be missed. `gain` is the beam's antenna gain relative
  // to the reference (RWS) beam — see beamGain in data/signalPath.ts — so a
  // narrow STT beam pulls in returns a wide search sweep would have missed at
  // the same range.
  //
  // Hits are integrated before the detection test runs, not tested one at a
  // time: a search sweep buffers one ray hit per frame the beam happens to
  // cross a hull, so one pass across one target ordinarily leaves several
  // hits in `hits`, not one. Testing each of those independently would be
  // several separate rolls of the same encounter — and since Pd never
  // actually reaches zero (detectionProbability's floor is RADAR_PFA), enough
  // independent rolls against a target with real but weak signal eventually
  // succeeds no matter how faint it is, which is a Monte Carlo artefact, not
  // a radar seeing further. A real set does not do this either: it integrates
  // a dwell's worth of pulses before its detector declares anything.
  //
  // integrationGroups decides which hits are one dwell using the radar's own
  // resolution cell (sameResolutionCell in data/signalPath.ts) — the same
  // anisotropic cell the tracking computer clusters returns by, so "which
  // hits are one look" and "can two contacts be told apart" share one
  // physical answer. Within a group the hits' signals sum (they are looks at
  // the same contact), and the sum is then divided by N to the integration
  // exponent (RADAR_INTEGRATION_GAIN_EXPONENT, ~0.5): real non-coherent
  // integration buys roughly √N in effective SNR, not N — each extra look is
  // worth part of a hit, and the whole group is accepted or rejected once.
  // `localNoiseFloor(point)` is the CFAR half of the budget — a caller (in
  // practice `CfarDetector`, systems/modules/cfarDetector.ts) reporting how
  // cluttered the ground picture is right there: 1 with nothing nearby,
  // growing wherever terrain or gas has been logging returns. Dividing
  // `totalSignal` by it is the same move a CFAR detector makes by *raising
  // its threshold* near clutter instead, done to the signal side of the
  // comparison rather than the floor side. Defaults to a flat 1 (no clutter
  // model) so a caller with nothing to say about the ground picture — a
  // missile seeker, say — is not forced to depend on one.
  //
  // `clutterFilter(point, radialSpeed)` is the Doppler half: the fraction of a
  // hit's energy the clutter filter passes, judged per hit on the echo's own
  // radial speed (CfarDetector.notchGain). It acts before integration, as a
  // filter in the signal chain does — a notched hull simply brings less back —
  // and defaults to passing everything, for a caller without a clutter filter.
  //
  // `report`, when given, is handed each group's verdict with the factors it
  // was made of (HitDecision) — the engineering console's receiver lines. It
  // only reads numbers the decision already used: the same draws are made in
  // the same order whether or not anybody listens, and a caller with no
  // listener passes nothing and pays for nothing.
  processHits(
    hits: BeamHit[],
    ownerPos: Vector2,
    ratedRange: number,
    gain: number = 1,
    localNoiseFloor: (point: Vector2) => number = () => 1,
    clutterFilter: (point: { x: number; y: number }, radialSpeed: number) => number = () => 1,
    report?: (decision: HitDecision) => void,
  ): RadarReturn[] {
    const returns: RadarReturn[] = [];

    // Scintillation: a real hull's presented RCS is not the fixed number
    // crossSection() measures, it fluctuates dwell to dwell (see
    // scintillation() below for the model). One draw per dwell — per
    // processHits call, i.e. per scan — shared by every resolution cell the
    // dwell lit up, not one draw per cell: the fluctuation is a property of
    // the target's aspect toward this scan, not of the receiver's cell grid,
    // and letting each cell roll its own would make the *composition* of
    // detected cells wander scan to scan (a cell here, a cell there), which
    // reads to the tracker as centroid motion a stationary hull never made.
    // This is what makes a marginal contact fade in bursts across several
    // sweeps rather than flickering independently frame to frame, and gives
    // the tracking computer's confidence decay and α-β filter something real
    // to smooth over.
    const scintillation = this.scintillation();

    for (const group of this.integrationGroups(hits, ownerPos)) {
      // Per-hit signal and the amplitude-weighted centroid. Weighting by
      // each hit's own signal — not averaging positions flat — is a poor
      // man's monopulse: the looks nearest the beam's boresight came back
      // with more of the beam pattern (beamPattern in data/signalPath.ts) and
      // they steer the contact, while a grazing edge-of-hull look barely
      // moves it. What the old α-trimmed centroid did discretely (cut the
      // outer fraction of each cluster by angle) falls out continuously from
      // the amplitudes.
      let totalSignal = 0;
      let weightedX = 0;
      let weightedY = 0;
      let weightedRange = 0;
      let weightedAngle = 0;
      // Before the notch, kept only for the report.
      let unfilteredSignal = 0;
      for (const hit of group) {
        const dx = hit.point.x - ownerPos.x;
        const dy = hit.point.y - ownerPos.y;
        const range = Math.hypot(dx, dy);
        const echo = this.echoSignal(range, ratedRange, hit, gain);
        const signal = echo * clutterFilter(hit.point, hit.radialSpeed);
        if (report) unfilteredSignal += echo;
        totalSignal += signal;
        weightedX += hit.point.x * signal;
        weightedY += hit.point.y * signal;
        weightedRange += range * signal;
        weightedAngle += Phaser.Math.RadToDeg(Math.atan2(dy, dx)) * signal;
      }
      // Non-coherent integration: the group's combined signal buys ~√N, not
      // N — see RADAR_INTEGRATION_GAIN_EXPONENT in radarGameSettings.ts.
      const effectiveSignal = totalSignal / Math.pow(group.length, RADAR_INTEGRATION_GAIN_EXPONENT);

      // CFAR: a target sitting against a rock or inside a gas cloud is judged
      // against a locally raised floor, not the flat one everywhere else.
      const floor = localNoiseFloor(this.groupCentre(group));
      const judgedSignal = effectiveSignal * scintillation / floor;
      const detected = isDetected(judgedSignal);
      if (report) {
        const exponent = Math.pow(group.length, RADAR_INTEGRATION_GAIN_EXPONENT);
        const echo = unfilteredSignal / exponent;
        report({
          rangePx: weightedRange / (totalSignal || 1),
          bearingDeg: weightedAngle / (totalSignal || 1),
          hits: group.length,
          echo,
          notch: echo > 0 ? effectiveSignal / echo : 1,
          scintillation,
          floor,
          judged: judgedSignal,
          pd: detectionProbability(judgedSignal),
          detected,
        });
      }
      if (!detected) continue;

      returns.push(this.jitteredReturn(
        ownerPos,
        weightedRange / totalSignal,
        weightedAngle / totalSignal,
        weightedX / totalSignal,
        weightedY / totalSignal,
        judgedSignal,
      ));
    }

    return returns;
  }

  // Plain centroid of a group's hit points — the point the CFAR floor is
  // sampled at (clutter is a property of the place, not of how loudly each
  // look came back).
  private groupCentre(group: BeamHit[]): Vector2 {
    let x = 0;
    let y = 0;
    for (const hit of group) {
      x += hit.point.x;
      y += hit.point.y;
    }
    return { x: x / group.length, y: y / group.length };
  }

  // Chain single-linkage clustering on raw hit points, by the radar's own
  // resolution cell (sameResolutionCell in data/signalPath.ts — anisotropic:
  // a fixed px width in range, a fixed angle across it): this is deciding
  // which of the hits one dwell left belong to one look at one contact, and
  // the honest boundary for that is the cell the radar cannot see inside —
  // not a separate tracking-side radius. Two hits on the same hull a
  // degree of bearing apart integrate together; two hits a hull's depth
  // apart in range (a bow-on hull spans several range bins) integrate
  // separately, and the tracking computer's cluster() merges the resulting
  // returns exactly as it would two contacts it cannot resolve.
  private integrationGroups(hits: BeamHit[], ownerPos: Vector2): BeamHit[][] {
    const cells = hits.map(hit => {
      const dx = hit.point.x - ownerPos.x;
      const dy = hit.point.y - ownerPos.y;
      return {
        hit,
        range: Math.hypot(dx, dy),
        angle: Phaser.Math.RadToDeg(Math.atan2(dy, dx)),
      };
    });

    const used = new Array(hits.length).fill(false);
    const groups: BeamHit[][] = [];

    for (let i = 0; i < hits.length; i++) {
      if (used[i]) continue;

      const group: BeamHit[] = [hits[i]];
      used[i] = true;

      // BFS frontier over cell indices, so the chain test runs from every
      // member and not just the seed.
      const frontierCells: { range: number; angle: number }[] = [cells[i]];
      let f = 0;
      while (f < frontierCells.length) {
        const pivot = frontierCells[f++];
        for (let j = 0; j < hits.length; j++) {
          if (used[j]) continue;
          if (sameResolutionCell(pivot, cells[j])) {
            group.push(hits[j]);
            used[j] = true;
            frontierCells.push(cells[j]);
          }
        }
      }

      groups.push(group);
    }

    return groups;
  }

  // A detected return's true geometry, jittered by the measurement noise its
  // own signal strength buys it (measurementJitterPx in data/signalPath.ts),
  // then snapped to the range/bearing bin a real receiver would actually
  // report it in — RADAR_PULSE_LENGTH_PX and RADAR_BEAM_WIDTH_DEG, the same
  // resolution cell TrackingComputer.cluster() groups returns by, so the
  // reported value only ever carries as much precision as this radar could
  // really claim. Both are applied in range and bearing rather than in x/y
  // directly — a real set's accuracy and resolution are a range figure and an
  // angular figure, not isotropic ones — then converted back to a point. The
  // amplitude the detection was made on rides along: it is what the tracking
  // computer's monopulse-style centroid is weighted by.
  private jitteredReturn(
    _ownerPos: Vector2,
    range: number,
    angle: number,
    x: number,
    y: number,
    signal: number,
  ): RadarReturn {
    const jitterPx = measurementJitterPx(signal);
    const jitteredRange = Math.max(0, range + this.gaussian() * jitterPx);
    // The same px wander subtends fewer degrees the further out it is.
    const angleJitterDeg = Phaser.Math.RadToDeg(Math.atan2(this.gaussian() * jitterPx, Math.max(range, 1)));
    const jitteredAngle = angle + angleJitterDeg;

    const binnedRange = Math.round(jitteredRange / RADAR_PULSE_LENGTH_PX) * RADAR_PULSE_LENGTH_PX;
    const binnedAngle = Math.round(jitteredAngle / RADAR_BEAM_WIDTH_DEG) * RADAR_BEAM_WIDTH_DEG;

    return {
      // The weighted centroid as measured, not rebuilt from the binned
      // range/bearing: the bins are the receiver's reporting resolution, the
      // centroid is the monopulse estimate the beam pattern formed, and the
      // tracking computer is better served by the estimate than by its
      // re-projection through the bin grid.
      point: new Phaser.Math.Vector2(x, y),
      range: binnedRange,
      angle: binnedAngle,
      signal,
    };
  }

  // Standard-normal sample (Box-Muller). A receiver's measurement noise is
  // Gaussian, not uniform — a return usually lands close to the truth and
  // only occasionally wanders far — so every jitter axis above draws from it.
  private gaussian(): number {
    const u1 = Math.max(Number.EPSILON, Math.random());
    const u2 = Math.random();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  // Target fluctuation, mean 1 so crossSection()'s nominal figure is
  // unchanged on average, but with real dwell-to-dwell spread either side of
  // it — the way many small scatterers adding with random phase actually
  // behave, rather than the fixed number alone would suggest. Swerling I's
  // own model is a single exponential draw (chi-squared, 2 degrees of
  // freedom); this radar's energy margins are already thin enough that its
  // long right tail and real mass near 0 turned "reliably held" contacts
  // noticeably less reliable for no gain in realism worth that cost, so this
  // uses Swerling III/IV's gentler model instead — a dominant scatterer plus
  // several small ones, chi-squared with 4 degrees of freedom (the mean of
  // two independent Exp(1) draws), half the variance of Swerling I while
  // still a standard, named fluctuation model and still real dwell-to-dwell
  // scintillation rather than none.
  private scintillation(): number {
    const draw = (): number => -Math.log(Math.max(Number.EPSILON, Math.random()));
    return (draw() + draw()) / 2;
  }

  // Jamming variant of processHits: every real hit is displaced by the *same*
  // bearing/range offset before the normal detection test runs. Because the
  // offset is shared, the spoofed returns stay clustered and the tracking
  // computer forms a single coherent false track — offset from (and replacing)
  // the real contact, since the genuine returns are discarded here. The hull's
  // cross-section and the gas it was seen through carry over unchanged, and the
  // detection test then runs at the range the return *appears* to come from —
  // the radar has no way to judge it by anything else.
  //
  // `jammerPower` is the burst's delivered signal at the victim (the J that
  // won the energy contest in systems/radar.ts). The ghost rides it: a
  // deception jammer does not merely bend the hull's echo, it *transmits a
  // false echo of its own* — its apparent strength is the jammer's, not the
  // hull's, so the spoofed look is priced as a reflector of whatever size
  // makes its return read at the burst's power at the spoofed range. A
  // jammer that wins the contest paints a ghost the victim can actually see;
  // pricing the ghost off the hull instead would make it fainter than the
  // real contact it replaced, which is not what deception jamming does.
  createFakeHits(
    hits: BeamHit[],
    ownerPos: Vector2,
    ratedRange: number,
    error: JammerError,
    gain: number = 1,
    jammerPower: number = 0,
  ): RadarReturn[] {
    const spoofed = hits.map((hit) => {
      const dx = hit.point.x - ownerPos.x;
      const dy = hit.point.y - ownerPos.y;
      const range = Math.max(0, Math.sqrt(dx * dx + dy * dy) + error.distance);
      const angleRad = Math.atan2(dy, dx) + Phaser.Math.DegToRad(error.angle);
      const point = new Phaser.Math.Vector2(
        ownerPos.x + Math.cos(angleRad) * range,
        ownerPos.y + Math.sin(angleRad) * range,
      );
      // The false echo's effective cross-section: whatever reflector makes
      // its return at the spoofed range carry the jammer's power, given the
      // same path (gas) and receive gain the real echo had. The hull's own
      // figure stands when the burst's power would make the ghost weaker
      // than the hull it is imitating — a jammer does not paint ghosts
      // fainter than the ship it is hiding.
      const ghostRcs = jammerPower > 0
        ? jammerPower * Math.pow(range / ratedRange, 4) / (hit.transmission * hit.transmission * gain * gain)
        : 0;
      return {
        ...hit,
        point,
        crossSection: Math.max(hit.crossSection, ghostRcs),
      };
    });

    return this.processHits(spoofed, ownerPos, ratedRange, gain);
  }
}
