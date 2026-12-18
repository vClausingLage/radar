import Phaser from 'phaser';
import { RadarReturn } from '../../data/radarReturn';
import { Track, TrackScanEntry } from '../../data/track';
import { Vector2 } from '../../../types';
import { sameResolutionCell } from '../../data/signalPath';
import { profileStart, profileStop } from '../../../performance/profiler';
import {
  MTI_ACTIVATION_DENSITY,
  MTI_RANGE_GLINT_PX,
  RADAR_TRACK_HISTORY_LENGTH,
  TRACK_CONFIDENCE_DECAY,
  TRACK_CONFIDENCE_GAIN,
  TRACK_CONFIDENCE_INITIAL,
  TRACK_COURSE_RANGE_EXPONENT,
  TRACK_COURSE_RANGE_REF_PX,
  TRACK_COURSE_WINDOW_SCANS,
  TRACK_FILTER_ALPHA,
  TRACK_FILTER_BETA,
  TRACK_GATE_RADIUS_PX,
  TRACK_MAX_MISSED_SCANS,
  TRACK_MIN_COURSE_SPEED_PX,
  TRACK_SCAN_LOG_LENGTH,
} from '../../data/radarGameSettings';

type TrackState = {
  track: Track;
  // Smoothed velocity vector (px per scan), separate from track.speed/dir
  // so the raw measurement and the filtered estimate stay distinct.
  velX: number;
  velY: number;
  missedScans: number;
  // Positions from the last few updates, oldest first, holding the baseline the
  // reported course is fitted over. Kept apart from track.history, which is the
  // rendered dot trail and is sized for the eye. One sample per update,
  // refreshed or coasted, so the spacing stays uniform in time and the fitted
  // slope stays a velocity.
  courseSamples: Vector2[];
  // The raw echo centroids of the last few updates, tagged with the update
  // they were measured on — what the MTI gate judges radial motion from.
  // Raw, not filtered: a raw centroid always lies among the hull's own
  // scatterers, so a parked hull's samples stay inside its glint and the
  // gate's glint allowance is a hard bound on them; the α-β output carries
  // a velocity state that can random-walk past any such bound. Only
  // measured updates go in (a coast has no echo to judge), so the samples
  // carry their update index and a gap stays a gap in time.
  echoSamples: { scan: number; x: number; y: number }[];
  // What the last recorded dwell did, so the narration speaks on a change
  // only. Unset until a dwell has been recorded.
  lastOutcome?: TrackScanEntry['outcome'];
};

// Mode-dependent knobs the owning radar sets per update. Defaults are the
// search-mode values; STT overrides all three.
type TrackingOptions = {
  // Aging timescale: updates without a return before the track is dropped.
  maxMissedScans?: number;
  // Simultaneous tracks maintained (TWS caps this; RWS does not).
  maxTracks?: number;
  priority?: (track: Track) => number;
  // Minimum detectable velocity, in px per update.
  minCourseSpeed?: number;
  // Updates of track history the reported course is fitted across.
  courseWindow?: number;
  // Whether the baseline is built from raw centroids instead of filtered track
  // positions. The two go wrong in opposite directions, and which one wins
  // depends entirely on how long the baseline is. Across four sweeps the
  // alpha-beta filter's velocity state has barely moved, so its output is the
  // measurement with the noise damped — 2.5x less scatter than the centroid,
  // pure gain. Across sixty STT frames that same state has random-walked far
  // enough that the output drifts coherently for a stretch at a time, and the
  // fit reads that drift as motion; there the centroid, scattered but unbiased
  // about the truth, is the only source a longer baseline can average down.
  courseFromMeasurements?: boolean;
  // Mean clutter density around a contact's position, reported by the
  // CfarDetector (search modes only). Given, a contact sitting in
  // significant clutter whose measured radial rate sits inside the notch
  // is rejected as clutter itself (MTI): the measurement still updates the
  // filter — the set keeps watching — but the echo is not accepted as
  // target evidence, so the track's confidence decays and, if the contact
  // never shows radial motion, it ages out like an unmatched one.
  mtiClutterDensity?: (point: { x: number; y: number }) => number;
  // Single-target tracking (STT): the gate around the one track being
  // followed does not pick a return, it follows the energy inside it. A real
  // range/angle tracker's split gate steers to balance the energy in its two
  // halves, so whatever echoes inside the gate together — the hull and a
  // chaff cloud it just threw, two ships flying close — pull the track toward
  // their amplitude-weighted centroid. The louder one wins the gate, and as
  // the two separate the track goes with it: that is how chaff walks a lock
  // off a target, and why it only manages it where it out-reflects the hull.
  energyGate?: boolean;
  // Scene ms the update runs at: stamps the scan log. Only read while the
  // scan log is on.
  now?: number;
};

export class TrackingComputer {
  private states: TrackState[] = [];
  private nextTrackId = 1;
  // Updates run so far — the clock the MTI echo samples are stamped with.
  private scan = 0;
  // Engineering narration (the console's tracker lines and a track's page).
  // Both are off until a reader asks: the player's radar switches them on,
  // an AI radar never does, and then none of the bookkeeping below runs.
  private scanLogOn = false;
  private observer: ((text: string) => void) | null = null;
  // The MTI judgement's numbers from the last isClutterLike() call, for the
  // note on a rejected echo: radial rate, the notch it was inside, and the
  // baseline updates (NaN while there is no baseline yet).
  private mtiRadial = NaN;
  private mtiLimit = NaN;
  // Echoes fused into the STT gate on the last update, to narrate changes.
  private lastFused = 1;

  // Keep a bounded per-dwell history on every track (Track.scanLog).
  setScanLog(on: boolean): void {
    this.scanLogOn = on;
  }

  // Receive the tracker's decisions as text lines, or stop (null). The caller
  // sets this only while somebody listens; no line is built otherwise.
  setObserver(observer: ((text: string) => void) | null): void {
    this.observer = observer;
  }

  // Called on every sweep completion (RWS) or every frame (STT). An update is
  // one scan whichever mode called it, but a search sweep and an STT frame are
  // two very different spans of time, so every timescale in TrackingOptions is
  // the caller's to set.
  update(
    returns: RadarReturn[],
    ownerPos: Vector2,
    {
      maxMissedScans = TRACK_MAX_MISSED_SCANS,
      maxTracks = Infinity,
      priority,
      minCourseSpeed = TRACK_MIN_COURSE_SPEED_PX,
      courseWindow = TRACK_COURSE_WINDOW_SCANS,
      courseFromMeasurements = false,
      mtiClutterDensity,
      energyGate = false,
      now = 0,
    }: TrackingOptions = {},
  ): Track[] {
    profileStart('TrackingComputer_update');
    this.scan++;
    profileStart('TrackingComputer_cluster');
    let centroids = this.cluster(returns);
    profileStop('TrackingComputer_cluster');
    if (energyGate && this.states.length === 1) {
      const before = centroids.length;
      centroids = this.fuseGate(centroids, this.predictedPos(this.states[0]));
      if (this.observer) this.narrateGate(before - centroids.length + 1);
    }
    const assignment = this.associate(centroids);
    const matched = new Set<number>();

    for (let c = 0; c < centroids.length; c++) {
      const centroid = centroids[c];
      const bestIdx = assignment[c];

      if (bestIdx >= 0) {
        matched.add(bestIdx);
        this.pushEchoSample(this.states[bestIdx], centroid, courseWindow);
        const clutterLike = this.isClutterLike(
          this.states[bestIdx], centroid, ownerPos, minCourseSpeed, courseWindow, mtiClutterDensity,
        );
        this.refresh(this.states[bestIdx], centroid, {
          minCourseSpeed,
          courseWindow,
          courseFromMeasurements,
          // MTI: a near-zero-radial-rate echo inside significant clutter is
          // clutter's own echo and is not accepted as target evidence. The
          // filter still measures (so a contact that starts moving can prove
          // itself within a couple of scans — an MTI filter needs pulses to
          // establish velocity too), but confidence decays and the missed-
          // scan counter runs, aging a stationary contact out.
          accept: !clutterLike,
        });
        if (this.scanLogOn || this.observer) {
          this.recordScan(this.states[bestIdx], clutterLike ? 'clutter' : 'hit', centroid.signal, now,
            clutterLike ? this.mtiNote() : undefined, maxMissedScans);
        }
      } else {
        const born = this.spawn(centroid);
        this.states.push(born);
        if (this.scanLogOn || this.observer) {
          this.recordScan(born, 'born', centroid.signal, now,
            `${Math.round(centroid.range)} px`, maxMissedScans);
        }
      }
    }

    for (let i = 0; i < this.states.length; i++) {
      if (!matched.has(i)) {
        this.coast(this.states[i], minCourseSpeed, courseWindow);
        if (this.scanLogOn || this.observer) {
          this.recordScan(this.states[i], 'coast', null, now, undefined, maxMissedScans);
        }
      }
    }
    if (this.observer) {
      for (const s of this.states) {
        if (s.missedScans >= maxMissedScans) {
          this.observer(`track #${s.track.id} dropped: ${s.missedScans} dwells without a believed echo, `
            + `confidence ${s.track.confidence.toFixed(2)}`);
        }
      }
    }
    this.states = this.states.filter(s => s.missedScans < maxMissedScans);

    // Apply slot priority only after normal ageing and drop rules.
    if (this.states.length > maxTracks) {
      this.states.sort((a, b) =>
        (priority?.(b.track) ?? 0) - (priority?.(a.track) ?? 0)
        || b.track.confidence - a.track.confidence
        || a.missedScans - b.missedScans
        || Phaser.Math.Distance.Squared(ownerPos.x, ownerPos.y, a.track.pos.x, a.track.pos.y)
          - Phaser.Math.Distance.Squared(ownerPos.x, ownerPos.y, b.track.pos.x, b.track.pos.y));
      if (this.observer) {
        for (const s of this.states.slice(maxTracks)) {
          this.observer(`track #${s.track.id} evicted: TWS keeps ${maxTracks}, lower priority or quality (confidence ${s.track.confidence.toFixed(2)})`);
        }
      }
      this.states = this.states.slice(0, maxTracks);
    }

    profileStop('TrackingComputer_update');
    return this.states.map(s => s.track);
  }

  // Plot-to-track association, one-to-one: each track takes at most one plot
  // per update and each plot feeds at most one track (global nearest
  // neighbour, solved greedily — every gated pair, shortest first). The
  // plot extractor (cluster(), below) has already decided by the resolution
  // cell whether a pair of hulls is one plot or two; the tracker must not
  // undo that. Letting every plot inside a track's gate feed that track —
  // the old rule — made the 200 px gate a second, far coarser resolution
  // limit: two ships 80 px apart came out of the receiver as two plots and
  // went into the scope as one track wandering between them. Now the second
  // plot, finding its nearest track already taken, starts a track of its
  // own. Returns, per centroid, the index of its track, or -1 for a new one.
  private associate(centroids: RadarReturn[]): number[] {
    profileStart('TrackingComputer_associate');
    const predicted = this.states.map(s => this.predictedPos(s));
    const pairs: { c: number; t: number; d: number }[] = [];
    for (let c = 0; c < centroids.length; c++) {
      for (let t = 0; t < predicted.length; t++) {
        const d = Phaser.Math.Distance.BetweenPoints(centroids[c].point, predicted[t]);
        if (d < TRACK_GATE_RADIUS_PX) pairs.push({ c, t, d });
      }
    }
    pairs.sort((a, b) => a.d - b.d);

    const assignment = new Array<number>(centroids.length).fill(-1);
    const taken = new Set<number>();
    for (const { c, t } of pairs) {
      if (assignment[c] >= 0 || taken.has(t)) continue;
      assignment[c] = t;
      taken.add(t);
    }
    profileStop('TrackingComputer_associate');
    return assignment;
  }

  // Chain single-linkage clustering with amplitude-weighted centroid. Two
  // returns join the same group when they fall in the same resolution cell
  // (sameResolutionCell in data/signalPath.ts) rather than within a flat px
  // radius: range resolution stays a fixed width at any range, cross-range
  // resolution is a fixed angle and so grows in px with range, exactly like
  // the ground map's own resolution cell — two ships close together at short
  // range read as two contacts and merge into one as the range that
  // separates them opens up, the same way a real beam would blur them.
  private cluster(returns: RadarReturn[]): RadarReturn[] {
    if (returns.length === 0) return [];

    profileStart('TrackingComputer_cluster_finding');
    const used = new Array(returns.length).fill(false);
    const centroids: RadarReturn[] = [];

    for (let i = 0; i < returns.length; i++) {
      if (used[i]) continue;

      const group: RadarReturn[] = [returns[i]];
      used[i] = true;

      let frontier = 0;
      while (frontier < group.length) {
        const pivot = group[frontier++];
        for (let j = 0; j < returns.length; j++) {
          if (used[j]) continue;
          if (sameResolutionCell(pivot, returns[j])) {
            group.push(returns[j]);
            used[j] = true;
          }
        }
      }

      centroids.push(this.weightedCentroid(group));
    }
    profileStop('TrackingComputer_cluster_finding');

    return centroids;
  }

  // Everything inside the tracking gate around `gateCenter` becomes one
  // measurement, at the energy centroid of what is in there (see
  // TrackingOptions.energyGate); whatever lies outside the gate is left as
  // it was.
  private fuseGate(centroids: RadarReturn[], gateCenter: { x: number; y: number }): RadarReturn[] {
    const inGate: RadarReturn[] = [];
    const outside: RadarReturn[] = [];
    for (const c of centroids) {
      const inside = Phaser.Math.Distance.BetweenPoints(c.point, gateCenter) < TRACK_GATE_RADIUS_PX;
      (inside ? inGate : outside).push(c);
    }
    if (inGate.length <= 1) return centroids;
    return [this.weightedCentroid(inGate), ...outside];
  }

  // Amplitude-weighted centroid — the bearing measurement a monopulse
  // comparator forms. Each return carries the effective signal its detection
  // was made on (RadarReturn.signal): looks nearer the beam boresight came
  // back with more of the beam pattern, grazing hull edges came back weak,
  // and a noise spike carries exactly the floor it cleared. Weighting the
  // mean by those amplitudes is what the old α-trimmed centroid did
  // discretely — cutting the outer fraction of each cluster by angle to
  // remove unstable edge hits — except the trim is no longer a flat geometric
  // rule: a real set forms the target bearing from how loudly each look came
  // back, and so does this.
  private weightedCentroid(group: RadarReturn[]): RadarReturn {
    let weightSum = 0;
    let cx = 0;
    let cy = 0;
    let cr = 0;
    let ca = 0;
    for (const r of group) {
      const w = Math.max(r.signal, 0);
      weightSum += w;
      cx += r.point.x * w;
      cy += r.point.y * w;
      cr += r.range * w;
      ca += r.angle * w;
    }

    // A cluster of only floor-level spikes has no amplitude structure to
    // read; fall back to the plain mean rather than divide into nothing.
    if (weightSum <= 0) {
      const cx0 = group.reduce((s, r) => s + r.point.x, 0) / group.length;
      const cy0 = group.reduce((s, r) => s + r.point.y, 0) / group.length;
      const cr0 = group.reduce((s, r) => s + r.range, 0) / group.length;
      const ca0 = group.reduce((s, r) => s + r.angle, 0) / group.length;
      return { point: new Phaser.Math.Vector2(cx0, cy0), range: cr0, angle: ca0, signal: 0 };
    }

    return {
      point: new Phaser.Math.Vector2(cx / weightSum, cy / weightSum),
      range: cr / weightSum,
      angle: ca / weightSum,
      signal: weightSum / group.length,
    };
  }

  // No return this scan: the track coasts on its last smoothed velocity rather
  // than freezing in place, and its confidence decays. Without this a single
  // dropped scan would strand the estimate behind a moving target, and in STT
  // the antenna — which is driven from this estimate — could never catch back
  // up once it lost a frame.
  private coast(state: TrackState, minCourseSpeed: number, courseWindow: number): void {
    state.missedScans++;
    state.track.confidence = Math.max(state.track.confidence - TRACK_CONFIDENCE_DECAY, 0);

    if (state.track.age <= 1) return;

    state.track.history.push(state.track.pos);
    if (state.track.history.length > RADAR_TRACK_HISTORY_LENGTH) {
      state.track.history.shift();
    }
    state.track.pos = {
      x: state.track.pos.x + state.velX,
      y: state.track.pos.y + state.velY,
    };

    // The coasted position still goes into the course baseline. Skipping it
    // would leave a hole in an otherwise evenly spaced series, and the fit
    // reads sample spacing as elapsed time — a dropout would come out as a
    // slowdown the target never made.
    // No measurement this update, so the coasted estimate stands in for one.
    this.pushCourseSample(state, state.track.pos, courseWindow);
    this.reportCourse(state, minCourseSpeed, courseWindow);
  }

  // Predict position one scan ahead from the current smoothed velocity.
  private predictedPos(state: TrackState): Vector2 {
    if (state.track.age > 1) {
      return {
        x: state.track.pos.x + state.velX,
        y: state.track.pos.y + state.velY,
      };
    }
    return state.track.pos;
  }

  // Whether this echo, matched to `state`, reads as clutter rather than a
  // target: it sits in significant clutter (per the CfarDetector's density
  // map) and its radial rate along the line of sight sits inside the notch.
  //
  // The rate is a least-squares slope across the echo's own raw centroids
  // over the course baseline, projected on the line of sight. Projecting in
  // world space keeps own-ship motion out of it: the rock and a parked hull
  // beside it stay put however the antenna platform moves, which is what a
  // real airborne MTI has to compensate for before it can notch clutter.
  //
  // The notch is centred on zero — static clutter has no radial rate — and
  // is as wide as the larger of two things. One is the blind speed: the
  // reported course's minimum detectable velocity, scaled by range the way
  // reportCourse scales it, because one threshold serves both questions in a
  // real set — how much motion the display will claim, and how much the MTI
  // filter will believe. The other is range glint, the clutter-spectrum
  // width of this engine: a sweep catches a hull on only one or two of its
  // scatterers, and which ones changes from sweep to sweep, so a big hull
  // bow-on jumps between nose and middle — tens of px of range for no motion
  // at all — and a four-sweep fit reads that as several px per sweep of
  // "radial rate". A real Doppler filter is never fooled that way: every part
  // of a parked hull has zero Doppler. A stand-in comparing scans is only as
  // unfooled once the contact has moved further across the baseline than its
  // echo glints while parked, which is the classic scan-to-scan MTI rule —
  // a target has to leave its own cell before the comparison sees it move.
  //
  // Until a full baseline is in, the rate is unknown and the echo sits in
  // the notch, exactly as an MTI filter is blind for its first pulses.
  private isClutterLike(
    state: TrackState,
    centroid: RadarReturn,
    ownerPos: Vector2,
    minCourseSpeed: number,
    courseWindow: number,
    mtiClutterDensity?: (point: { x: number; y: number }) => number,
  ): boolean {
    if (!mtiClutterDensity) return false;
    if (mtiClutterDensity(centroid.point) < MTI_ACTIVATION_DENSITY) return false;

    const samples = state.echoSamples;
    this.mtiRadial = NaN;
    this.mtiLimit = NaN;
    if (samples.length < Math.max(2, courseWindow)) return true;
    // Updates the baseline spans — more than its sample count less one when
    // a coast left a gap in it.
    const span = samples[samples.length - 1].scan - samples[0].scan;
    if (span <= 0) return true;

    const bearing = Math.atan2(centroid.point.y - ownerPos.y, centroid.point.x - ownerPos.x);
    const ux = Math.cos(bearing);
    const uy = Math.sin(bearing);
    const along = samples.map(s => s.x * ux + s.y * uy);

    const n = samples.length;
    const meanScan = samples.reduce((sum, s) => sum + s.scan, 0) / n;
    const meanAlong = along.reduce((sum, a) => sum + a, 0) / n;
    let scanVariance = 0;
    let cov = 0;
    for (let i = 0; i < n; i++) {
      const dScan = samples[i].scan - meanScan;
      scanVariance += dScan * dScan;
      cov += dScan * (along[i] - meanAlong);
    }
    // px per update, positive opening.
    const radial = cov / scanVariance;

    // Same range scaling reportCourse applies: wander is angular at heart
    // and spreads into more pixels the further out the contact sits.
    const blind = minCourseSpeed
      * (centroid.range / TRACK_COURSE_RANGE_REF_PX) ** TRACK_COURSE_RANGE_EXPONENT;
    // Glint is a spread in range, not in angle: it does not grow with range.
    const glint = MTI_RANGE_GLINT_PX / span;
    this.mtiRadial = radial;
    this.mtiLimit = Math.max(blind, glint);
    return Math.abs(radial) < this.mtiLimit;
  }

  // The MTI judgement of the last isClutterLike(), in words.
  private mtiNote(): string {
    if (Number.isNaN(this.mtiRadial)) return 'MTI: no radial-rate baseline yet, echo sits in the notch';
    return `MTI: radial ${this.mtiRadial.toFixed(2)} px/scan inside notch +-${this.mtiLimit.toFixed(2)}`;
  }

  // The STT gate fused `count` echoes into one measurement (1 = nothing to
  // fuse). Narrated when it changes, not every frame it persists.
  private narrateGate(count: number): void {
    if (count === this.lastFused) return;
    this.lastFused = count;
    this.observer?.(count > 1
      ? `STT gate: ${count} echoes share the gate, the lock follows their energy centroid`
      : 'STT gate: one echo in the gate again');
  }

  // One dwell into a track's history, and the decision narrated when it
  // changes what the track is doing (a birth, a first miss, a clutter
  // rejection, a recovery) rather than on every uneventful repeat.
  private recordScan(
    state: TrackState,
    outcome: TrackScanEntry['outcome'],
    signal: number | null,
    now: number,
    note: string | undefined,
    maxMissedScans: number,
  ): void {
    const track = state.track;
    const log = this.scanLogOn ? (track.scanLog ??= []) : undefined;
    const previous = state.lastOutcome;
    state.lastOutcome = outcome === 'born' ? 'hit' : outcome;
    if (log) {
      log.push({ scan: this.scan, at: now, outcome, signal, confidence: track.confidence, note });
      if (log.length > TRACK_SCAN_LOG_LENGTH) log.shift();
    }
    if (!this.observer) return;
    const sig = signal === null ? '' : ` signal ${signal.toFixed(2)},`;
    const conf = `confidence ${track.confidence.toFixed(2)}`;
    if (outcome === 'born') {
      this.observer(`track #${track.id} started at ${note}:${sig} ${conf}`);
    } else if (outcome !== (previous ?? 'hit')) {
      if (outcome === 'hit') this.observer(`track #${track.id} echo believed again:${sig} ${conf}`);
      else if (outcome === 'clutter') this.observer(`track #${track.id} echo rejected as clutter-like (${note}): ${conf}`);
      else this.observer(`track #${track.id} no echo: coasting, ${conf}, missed ${state.missedScans}/${maxMissedScans}`);
    }
  }

  // One raw echo centroid into the MTI baseline, and anything older than the
  // baseline dropped — by update index, so a coasted update leaves a gap
  // rather than a sample.
  private pushEchoSample(state: TrackState, centroid: RadarReturn, courseWindow: number): void {
    state.echoSamples.push({ scan: this.scan, x: centroid.point.x, y: centroid.point.y });
    state.echoSamples = state.echoSamples.filter(s => s.scan > this.scan - courseWindow);
  }

  // α-β filter update. The innovation (measurement minus prediction) corrects
  // both position and velocity estimates, damping noise across scans.
  private refresh(
    state: TrackState,
    centroid: RadarReturn,
    { minCourseSpeed, courseWindow, courseFromMeasurements, accept }: Required<
      Pick<TrackingOptions, 'minCourseSpeed' | 'courseWindow' | 'courseFromMeasurements'>
    > & { accept: boolean },
  ): void {
    const predicted = this.predictedPos(state);

    // Innovation: how far off was the prediction?
    const innX = centroid.point.x - predicted.x;
    const innY = centroid.point.y - predicted.y;

    // Corrected position and velocity
    const newX = predicted.x + TRACK_FILTER_ALPHA * innX;
    const newY = predicted.y + TRACK_FILTER_ALPHA * innY;
    state.velX += TRACK_FILTER_BETA * innX;
    state.velY += TRACK_FILTER_BETA * innY;

    // Record the position we're leaving as trail history (oldest first, capped).
    state.track.history.push(state.track.pos);
    if (state.track.history.length > RADAR_TRACK_HISTORY_LENGTH) {
      state.track.history.shift();
    }

    state.track.pos = { x: newX, y: newY };
    state.track.dist = centroid.range;
    this.pushCourseSample(
      state,
      courseFromMeasurements ? { x: centroid.point.x, y: centroid.point.y } : state.track.pos,
      courseWindow,
    );
    this.reportCourse(state, minCourseSpeed, courseWindow);
    state.track.age++;
    state.track.lastUpdate = 0;
    if (accept) {
      state.track.confidence = Math.min(state.track.confidence + TRACK_CONFIDENCE_GAIN, 1.0);
      state.missedScans = 0;
    } else {
      // MTI-rejected: measured but not believed. The decay mirrors a coast
      // (TRACK_CONFIDENCE_DECAY there too) so a contact the set refuses to
      // believe ages out on the same clock an unmatched one would.
      state.track.confidence = Math.max(state.track.confidence - TRACK_CONFIDENCE_DECAY, 0);
      state.missedScans++;
    }
  }

  // One sample per update into the course baseline, oldest dropped once the
  // window is full. The window is a length in updates, so shrinking it (a mode
  // change) has to take effect at once rather than bleeding stale samples in.
  private pushCourseSample(state: TrackState, sample: Vector2, courseWindow: number): void {
    state.courseSamples.push(sample);
    if (state.courseSamples.length > courseWindow) {
      state.courseSamples.splice(0, state.courseSamples.length - courseWindow);
    }
  }

  // Course and speed as reported to the scope, the weapons and the voice
  // callouts. They are fitted across the course baseline rather than read off
  // the filter's velocity directly: one update's velocity estimate carries that
  // update's full centroid wander, and on a contact that is barely moving that
  // wander is the entire signal — the heading then swings through every point
  // of the compass while the target sits still. A least-squares slope across
  // the baseline averages the wander out, and it steadies a moving contact's
  // vector for the same reason.
  //
  // Note this is deliberately a second, independent estimate rather than the
  // filter's: the filter is tuned to follow the target for the antenna and the
  // gate, this one is tuned to answer what course the contact is making.
  //
  // Below the minimum detectable velocity the fit is wander whatever the
  // baseline, so the track reports zero speed and holds its last heading. The
  // scope draws no vector on it, the way a set that cannot resolve a contact's
  // motion simply does not claim a course for it, and a SARH seeker fed this
  // track leads on nothing rather than on noise. A target thrown across the
  // gate by decoys drags the whole baseline around with it, which fits a large
  // and fast-changing slope, so that scatter survives untouched.
  private reportCourse(state: TrackState, minCourseSpeed: number, courseWindow: number): void {
    const samples = state.courseSamples;

    // A course fitted from a baseline that is not yet filled is a course fitted
    // from noise — the shorter the baseline, the wilder the slope it supports.
    // The set holds off until it has had a decent look, which for a freshly
    // entered STT lock is about half a second.
    if (samples.length < Math.max(2, courseWindow / 2)) {
      state.track.speed = 0;
      return;
    }

    // Least-squares slope of x and y against sample index, i.e. px per update.
    const meanIdx = (samples.length - 1) / 2;
    let idxVariance = 0;
    let covX = 0;
    let covY = 0;
    for (let i = 0; i < samples.length; i++) {
      const dIdx = i - meanIdx;
      idxVariance += dIdx * dIdx;
      covX += dIdx * samples[i].x;
      covY += dIdx * samples[i].y;
    }

    const velX = covX / idxVariance;
    const velY = covY / idxVariance;
    const speed = Math.sqrt(velX * velX + velY * velY);

    // The threshold is quoted at a reference range and grows with the contact's
    // own: wander is angular at heart, so it spreads into more pixels the
    // further out the return comes from.
    const rangeScale = (state.track.dist / TRACK_COURSE_RANGE_REF_PX) ** TRACK_COURSE_RANGE_EXPONENT;
    if (speed < minCourseSpeed * rangeScale) {
      state.track.speed = 0;
      return;
    }

    state.track.dir = Phaser.Math.RadToDeg(Math.atan2(velY, velX));
    state.track.speed = speed;
  }

  private spawn(centroid: RadarReturn): TrackState {
    return {
      missedScans: 0,
      velX: 0,
      velY: 0,
      courseSamples: [{ x: centroid.point.x, y: centroid.point.y }],
      echoSamples: [{ scan: this.scan, x: centroid.point.x, y: centroid.point.y }],
      track: {
        id: this.nextTrackId++,
        pos: { x: centroid.point.x, y: centroid.point.y },
        dist: centroid.range,
        dir: 0,
        speed: 0,
        age: 0,
        lastUpdate: 0,
        confidence: TRACK_CONFIDENCE_INITIAL,
        history: [],
      },
    };
  }

  getTracks(): Track[] {
    return this.states.map(s => s.track);
  }

  // Where the filter expects the target to be on the next update. This is the
  // aim point an STT antenna is driven to: an estimate built from measurements,
  // carrying the filter's lag, not the target's true position.
  getPredictedPos(trackId: number): Vector2 | null {
    const state = this.states.find(s => s.track.id === trackId);
    return state ? this.predictedPos(state) : null;
  }

  // Tracks handed in from outside (a mode change, or the datalink picture) come
  // with no baseline behind them: the course has to be re-fitted from the
  // updates that follow, at whatever rate the new mode runs.
  setTracks(tracks: Track[]): void {
    this.states = tracks.map(t => ({
      track: t,
      missedScans: 0,
      velX: 0,
      velY: 0,
      courseSamples: [t.pos],
      echoSamples: [],
    }));
  }
}
