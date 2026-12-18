import Phaser from "phaser";

// A reflection the beam found, before the receiver has decided whether there
// was enough energy in it to count as a return. It carries what the signal
// budget needs beyond the geometry: how much hull was presented to the beam,
// and how much of the pulse survives a crossing of the medium in between.
export type BeamHit = {
  point: Phaser.Math.Vector2;
  // Hull cross-section relative to the reference hull (see data/signalPath.ts).
  crossSection: number;
  // Search pulses can have different off-axis gain within one sweep.
  pulseGain?: number;
  // ONE-WAY transmission through gas (and chaff) on this path; 1 in clear space.
  // returnSignal squares it for the trip out and back — never hand it a figure
  // that already has.
  transmission: number;
  // The reflector's own velocity along the line of sight (px per physics step,
  // signalPath.radialSpeed) — the echo's Doppler, measured off the echo just as
  // its range is. Zero for terrain and chaff, which do not move.
  radialSpeed: number;
}

// What the receiver measured for one reflection, before any detection
// decision: the bearing and range it came from and the energy it carried,
// as a ratio to the noise floor (1 = exactly the floor). This is the raw
// receiver video — every echo, the ones too faint to count included.
export type ReceivedSignal = {
  bearingDeg: number;
  rangePx: number;
  signal: number;
}

// A reflection that made it through the receiver: this is what the tracking
// computer gets to see. `signal` is the effective signal ratio the group of
// hits was detected on (after non-coherent integration, scintillation and
// CFAR — the same number the detection test judged), and it is the amplitude
// the tracking computer's centroid is weighted by: a real set's monopulse
// comparator forms the target's bearing from exactly this — how much of the
// beam pattern each look came back with — so the loudest look steers the
// contact and a marginal edge-of-beam look barely moves it.
export type RadarReturn = {
  point: Phaser.Math.Vector2;
  range: number;
  angle: number;
  // Signal ratio the detection was made on (>= RADAR_PFA by construction).
  signal: number;
}

// The receiver's verdict on one integration group, with the factors it was
// made of, handed to a reporter only when somebody is listening (see
// Receiver.processHits). `echo` is the integrated signal before the Doppler
// notch; the notch, scintillation and CFAR floor are the three multipliers
// the judged figure then went through. Nothing here is recomputed: these are
// the numbers the detection roll used.
export type HitDecision = {
  rangePx: number;
  bearingDeg: number;
  hits: number;          // looks integrated into this decision
  echo: number;          // integrated signal, ratio to the noise floor, before the notch
  notch: number;         // fraction the Doppler clutter filter passed (1 = untouched)
  scintillation: number; // this dwell's RCS fluctuation draw
  floor: number;         // CFAR floor multiplier at the group (1 = clear)
  judged: number;        // echo x notch x scintillation / floor: what Pd was read at
  pd: number;            // detection probability at `judged`
  detected: boolean;     // the roll's outcome
}
