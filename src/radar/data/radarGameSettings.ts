/**
 * Shared radar game settings.
 *
 * Sections are grouped by the module that consumes the values, so tuning a
 * specific behaviour starts near its owning system while still keeping the
 * constants out of implementation files.
 */

// ── Radar core (systems/radar.ts) ───────────────────────────────────────────

// Default ship-radar range in world pixels (700). This is the range the scope
// SHOWS, not how far the pulse travels or how far anything can hear it.
//
// Why the scope stops here: it cuts down the chance of an older signal - a
// late echo arriving after the radar has moved on to its next pulses - being
// turned into a track on the picture. A real pulse radar limits its displayed
// range for the same reason (range ambiguity). The sim does not model such
// late echoes; the limit stands in for it.
//
// What it is NOT: a wall for energy. The pulse carries on, and detection is
// settled by the energy budget in data/signalPath.ts:
//   - an RWR is warned from well beyond this ring (one-way, range^2, out to
//     ~1.69x), by a radar that has no track on it because the echo is too weak
//     to make it back (two-way, range^4). This is intended - never "fix" an
//     RWR warning from outside the ring;
//   - a big hull's echo can still be detected past the ring, but it is not
//     drawn and weapons cannot use it.
// The same value is also the reference the energy budget is quoted at (a
// reference hull's echo is exactly at the noise floor here).
export const RADAR_DEFAULT_RANGE_PX = 700;

// Default sweep width used when an emitter sends a pulse without an explicit
// antenna cone.
export const RADAR_DEFAULT_SWEEP_WIDTH_DEG = 60;

// Physics steps per second (Matter default), used to convert the missiles'
// per-step speed and flight lifetime into a max-range distance (px).
export const PHYSICS_FPS = 60;

// ── simulation clock (Game.update) ──
// The radar, the tracker and the AI count in ticks, not in display frames:
// every *_FRAMES constant here, the antenna's step per sweep and a ship's
// turn rate per call were written for 60 of them a second. The scene runs
// them on this fixed step whatever the display refreshes at, so a 144 Hz
// monitor gets the same radar and the same opponent as a Steam Deck.
export const SIM_STEP_MS = 1000 / PHYSICS_FPS;
// A frame that took longer than this many ticks (a stalled tab) drops the
// rest rather than catching up in one burst of simulation.
export const SIM_MAX_TICKS_PER_FRAME = 5;
// Float slack so a display delivering exactly 1000/60 ms never rounds down to
// no tick at all.
export const SIM_TICK_TOLERANCE_MS = 0.05;

// TWS tracks at most this many targets simultaneously.
export const MAX_TWS_TRACKS = 3;

// Narrow STT tracking beam width (deg). This is a real angular gate, not a
// display value: only reflectors inside the beam return energy, so a target
// the antenna fails to keep centred simply stops being seen.
export const STT_BEAM_DEG = 6;

// Angular spacing (deg) of the rays that sample a tracking beam. One ray would
// be a pencil of zero width; a fan at fixed spacing gives the beam its actual
// angular extent at whatever width it is currently using, and the several
// returns off a target's hull feed the tracking computer's clustering the same
// way a sweep's worth of RWS hits does. Finer than a ship's angular size at
// max range, so nothing slips between rays.
export const STT_BEAM_RAY_SPACING_DEG = 1.5;

// A lock is designated off an RWS track, whose position can be a whole sweep
// old — far more bearing error than the track beam is wide. So the beam opens
// up for a short acquisition dwell, finds the target for real, and only then
// collapses to STT_BEAM_DEG. Same reason a real set has an acquisition beam
// distinct from its tracking beam.
export const STT_ACQUISITION_BEAM_DEG = 20;
export const STT_ACQUISITION_FRAMES = 30;

// Frames without a return before STT lock breaks (~0.75 s at 60 fps).
export const STT_LOCK_BREAK_FRAMES = 45;

// Half-width (px) of the STT range gate: the lock listens only to echoes this
// close in range to where it expects the target — a pulse length and a half
// (RADAR_PULSE_LENGTH_PX) either side, the early and late gates of a real
// range tracker, with room for the spread of hits across a hull's near face.
// Whatever else the beam lights outside it — the rest of a chaff cloud, a rock
// behind the target — cannot pull the lock; what can is the slice of cloud
// that shares the hull's cell.
export const STT_RANGE_GATE_PX = 15;

// How long (ms) the placed VIM-220 waypoints take to fade out once the missile
// carrying them has passed its first waypoint or been destroyed.
export const VIM220_WAYPOINT_FADE_MS = 600;

// ── Signal path / energy budget (data/signalPath.ts) ───────────────────────
//
// RADAR_DEFAULT_RANGE_PX above is a *display* setting: how far out the scope
// draws its cone, its range ring and its contacts. It is not a wall the pulse
// stops at. What the radar can actually do is settled by energy instead:
//
//   - The pulse spreads as it travels, so the energy reaching a ship out there
//     falls with the square of the range — one way. That ship only has to hear
//     it to know it is being swept, which is why an RWR warns well beyond the
//     range shown on the emitter's own scope.
//   - A return makes the trip twice and reflects off a hull in between, so it
//     falls with the fourth power of the range and scales with how much hull
//     is presented. That is what decides whether a track forms.
//
// Both are normalised so that 1 is the least signal a radar receiver can still
// make a detection out of — its noise floor. The rated range is *defined* as
// the range where a reference hull in clear space returns exactly that, which
// is why an average contact fades out about at the ring, a big one is still
// there beyond it, and a small one has gone before it.
export const RADAR_TWO_WAY_RANGE_POWER = 4;
export const RADAR_ONE_WAY_RANGE_POWER = 2;

// Noise floor of a passive warning receiver, as a fraction of a radar
// receiver's. An RWR has the easier job — it listens for the transmitter
// itself rather than for a faint echo of it — so it clears its floor further
// out. The free-space warning range that follows is rated / sqrt(0.35), a bit
// under 1.7x rated: being outside a radar's range is no protection from
// knowing it is looking at you.
export const RWR_NOISE_FLOOR = 0.35;

// Hull width (px, measured across the line of sight) the rated range is quoted
// for — a cruiser bow-on. A contact presenting more than this throws back more
// energy and is seen further out; less, and it fades earlier. This is what
// makes aspect matter: a cargo hauler broadside is well over twice the
// reflector it is bow-on, so beaming a search radar is a real tactic and not
// just a display quirk.
export const RADAR_REFERENCE_CROSS_SECTION_PX = 28;

// Ceiling on that ratio, so one absurdly long hull cannot make every pulse
// worth tracing halfway across the world.
export const RADAR_MAX_CROSS_SECTION = 4;

// How sharply specularFactor's incidence cosine falls off away from normal —
// 1 would be a plain (Lambertian) shade, matched to the exponent
// TerrainMapper.resolveCell already uses for its incidence-weighted bloom.
// Kept modest rather than a true mirror-like plate's much higher exponent: a
// value that crushed every non-broadside facet toward zero would double up
// with crossSection's own aspect dependence hard enough to make most hulls
// nearly invisible off dead-broadside, which is a different, stronger claim
// than "glints matter" — the constant exists precisely so that balance can
// be retuned without touching the formula.
export const RADAR_SPECULAR_EXPONENT = 2;

// Design false-alarm probability the detection threshold is built around.
// `detectionProbability()` uses the Swerling I closed form
// Pd = Pfa ^ (1 / (1 + signal)) — the same Neyman-Pearson threshold that sets
// a chosen false-alarm rate also sets how fast Pd climbs with signal, so one
// number does both jobs. A real set drives this down to 1e-6 or lower, spread
// across thousands of range-Doppler-azimuth cells; this radar tests one
// integrated dwell per sweep leg instead (Receiver.processHits groups a
// leg's ray hits and tests the group once — see its comment for why that
// grouping matters here specifically).
//
// Pfa is not just a rare-event knob here, it is a hard floor: Pd is
// monotonically increasing in signal, so no real return, however distant,
// can ever score below Pfa itself — only approach it in the limit. A value
// picked to match the placeholder curve's old knee (0.05) turned out too high
// for that floor to stay unnoticed: watched for long enough (several sweep
// legs), even a target with essentially nothing left of it would eventually
// clear a 5%-per-look floor. Lower, so "essentially never, across a
// realistic watch" holds — while a target with real signal to spare still
// climbs to a confident Pd well above the floor, and the integration above
// is what keeps that side of the curve honest at this lower setting.
export const RADAR_PFA = 0.008;

// Non-coherent integration law: how the signal of a dwell's worth of hits
// combines before the detection test. A group of N hits sums to at most N
// times one hit's signal, but a real detector integrating non-coherently
// (no phase alignment between looks) buys roughly the *square root* of N in
// effective SNR, not N — so the summed group is divided by N to this
// exponent. 1.0 would be the naive sum-then-threshold this replaces (each
// extra look worth a full hit's signal, detection too cheap); 0.5 is the
// textbook ~√N curve for a square-law detector. The grouping of which hits
// belong to one dwell is the resolution cell itself (sameResolutionCell in
// data/signalPath.ts) — the same anisotropic cell the tracking computer
// clusters returns by, so "which hits are one look at one contact" and "can
// two contacts be told apart" are one answer, not a tracking rule next to a
// differently-shaped receiver rule.
export const RADAR_INTEGRATION_GAIN_EXPONENT = 0.5;

// Sensitivity time control (signalPath.stcGain, applied in Receiver): range
// (px) out to which the ship radar's receiver gain is still ramping up after
// each pulse. The two-way range law makes the first range cells absurdly
// loud — a chaff cloud blooming round the radar's own hull, 15 px out, would
// otherwise echo some ten thousand times the noise floor and outshout even
// the Doppler notch. A real set ramps its receiver gain with R⁴ over the first
// stretch after the pulse, so inside this range an echo arrives no louder
// than the same reflector would at this range. Far enough out to flatten the
// own cloud below the notched noise floor, close enough that a hull at knife
// range still comes back thousands of times over it. The missile seeker has no
// STC: its whole job is the terminal end.
export const RADAR_STC_RANGE_PX = 100;

// 1-sigma position jitter (px) applied to a detected return, at the noise
// floor (signal = 1). A real set's measurement accuracy improves with SNR as
// resolution / sqrt(2 * SNR) — accuracy, not resolution itself; the
// resolution cell it is quoted against RADAR_PULSE_LENGTH_PX/RADAR_BEAM_WIDTH_DEG
// share is a separate question (can two contacts be told apart at all), this
// is how well one contact's own position is known. Kept well under a
// resolution cell's own extent so a jittery track still reads as the same
// contact, not a new one.
export const RADAR_MEASUREMENT_JITTER_REF_PX = 14;

// Ceiling on the jitter above, so a return sitting right at the detection
// floor (signal barely above 0) cannot roll a jitter large enough to place it
// implausibly far from the geometry that produced it.
export const RADAR_MEASUREMENT_JITTER_MAX_PX = 55;

// ── Antenna sweep (systems/modules/antenna.ts) ──────────────────────────────

// Degrees the antenna sweep moves per update frame.
export const ANTENNA_SWEEP_STEP_DEG = 1;

// Maximum rate (deg/s) the antenna servo can slew the beam while tracking in
// STT. A target whose bearing rate exceeds this out-turns the antenna: the
// beam falls behind, the returns stop, and the lock starves.
// Tuned to this world's kinematics: ships make ~0.5 px/step, so a target
// crossing at a few hundred pixels' range turns through roughly 5-15 deg/s of
// bearing. Above this the beam cannot keep station on it.
export const ANTENNA_SLEW_RATE_DEG_PER_SEC = 20;

// Search-cone width per radar mode. For STT this is the antenna's gimbal
// limit — the beam cannot be pointed outside it — and the cone still drawn on
// the HUD; the illuminating beam itself is STT_BEAM_DEG wide.
export const ANTENNA_AZIMUTH_DEG_BY_MODE = {
  rws: 60,
  tws: 45,
  stt: 60,
  // Full-circle search for the fixed early-warning dish (systems/radar.ts 'dome').
  dome: 360,
  // Transmitter off — the antenna never sweeps, so this value is never read.
  emcon: 0,
  // Transmitter off as well: the IRST looks, not the antenna. Its own window is
  // IRST_FIELD_OF_REGARD_DEG.
  irst: 0,
} as const;

// Beam width the rest of the energy budget is quoted for — RWS, this radar's
// primary search mode, so `RADAR_REFERENCE_CROSS_SECTION_PX` and every other
// constant tuned against the rated range keep meaning what they were tuned
// for (see `beamGain` in data/signalPath.ts).
export const ANTENNA_REFERENCE_BEAM_WIDTH_DEG: number = ANTENNA_AZIMUTH_DEG_BY_MODE.rws;

// Fraction of the main lobe's gain that still radiates everywhere else —
// the flat floor `beamPattern` (data/signalPath.ts) sits on outside its
// Gaussian main lobe. What this buys: a ship just off the beam's exact
// instantaneous bearing is not perfectly deaf to it — real antennas leak in
// every direction, just far more weakly. -20 dB-ish, picked generously for a
// one-floor model — real sidelobes run lower still, but a receiver here only
// gets one ray's worth of main-beam illumination a frame to lean on, the
// same reasoning RADAR_FALSE_ALARM_RATE is tuned against.
export const ANTENNA_SIDELOBE_LEVEL = 0.02;

// The physical beam's own width and pulse length — hardware properties of
// this one radar, so the ground map (TerrainMapper) and the tracking
// computer's resolution cell (below) are quoted against the same numbers
// rather than each inventing its own. Previously terrain-only constants,
// moved here once the tracking computer needed them too: `RADAR_BEAM_WIDTH_DEG`
// is the instantaneous pencil beam's width (not ANTENNA_REFERENCE_BEAM_WIDTH_DEG,
// which is the *sector* a search mode sweeps that beam across), and
// `RADAR_PULSE_LENGTH_PX` is how far a return smears in range after the pulse's
// leading edge lands.
export const RADAR_BEAM_WIDTH_DEG = 3;
export const RADAR_PULSE_LENGTH_PX = 10;

// ── Tracking computer (systems/modules/trackingComputer.ts) ────────────────

// Gate radius (px) around the predicted track position for association.
export const TRACK_GATE_RADIUS_PX = 200;

// Drop a track after this many consecutive scans with no return.
export const TRACK_MAX_MISSED_SCANS = 4;

// Alpha-beta filter gains. Alpha smooths position, beta smooths velocity.
// Lower alpha means smoother track with higher lag.
export const TRACK_FILTER_ALPHA = 0.35;
export const TRACK_FILTER_BETA = 0.08;

// Course and speed reported on a track are fitted across a window of past track
// positions instead of being read straight off the alpha-beta velocity. A
// single update's velocity carries that update's full centroid wander; a slope
// across the window averages it out. Longer is steadier but slower to show a
// turn.
//
// The window is sized in updates, so each mode needs its own. A search sweep
// advances a cruising contact ~6 px, far above the ~1 px of wander between
// sweeps, and four of them suffice — and four is as many as it can afford,
// since four sweeps is already three and a half seconds of lag behind a turn.
// A single STT frame advances the same contact only 0.1 px against 1-2 px of
// per-frame wander — twenty times more noise than signal — so STT has to
// integrate across a couple of seconds of frames before the motion emerges.
// It can afford to: those two seconds cost the reported course its currency,
// but the alpha-beta filter driving the antenna and the gate is untouched, so
// the lock itself stays as quick as ever.
export const TRACK_COURSE_WINDOW_SCANS = 4;
export const TRACK_STT_COURSE_WINDOW_FRAMES = 120; // shorter: more 'liveliness' on the direction, longer: more stability on the direction update

// Minimum detectable velocity for the search picture, in px per sweep, quoted
// at the reference range below. Between sweeps the centroid of a motionless
// contact still wanders as the beam paints a different part of its hull, while
// a contact at cruise moves ~6 px; anything fitted below this threshold is that
// wander, not motion, so the track reports zero speed and holds its last
// heading instead of swinging one through every point of the compass.
export const TRACK_MIN_COURSE_SPEED_PX = 1.2;

// The same threshold for STT, in px per frame at the reference range. Across the
// 120-frame baseline the fitted slope of a motionless contact stays around
// 0.014 px/frame there, while a ship at cruise makes 0.1, so this sits between
// the two: a locked contact genuinely under way keeps its course, one sitting
// still reports none, and the SARH seeker is never handed wander as a lead
// angle. The cost is the blind zone any real set has — a contact crawling at a
// fifth of cruise is not resolved as moving, and the missile pursues it instead
// of leading it.
export const TRACK_STT_MIN_COURSE_SPEED_PX = 0.02;

// Range the two thresholds above are quoted at, and the exponent the threshold
// grows by with the contact's range. Centroid wander is not a fixed number of
// pixels: the beam's angular width spreads into a wider cross-range cell the
// further out the contact is, and the range-power falloff leaves fewer returns
// per sweep to average, so the wander grows faster than the range does. Both
// modes measure roughly 4x the wander at 573 px that they do at 300 px — close
// to the square of the range ratio — and a threshold that did not grow with it
// would put a moving vector on every distant contact.
export const TRACK_COURSE_RANGE_REF_PX = 300;
export const TRACK_COURSE_RANGE_EXPONENT = 2;

// STT runs one update per frame rather than one per sweep, so its aging
// timescale is its own: frames without a return before the track is dropped.
// A high figure keeps the lock alive through brief dropouts without
// conflicting with the sweep timescale.
export const TRACK_STT_MAX_MISSED_FRAMES = 90;

// The confidence ladder a track climbs and falls on. A fresh track starts
// low — a single cluster is as likely a thermal false alarm as a contact —
// gains on each accepted update, and decays on each missed or MTI-rejected
// one, the same decay either way, so a contact the set refuses to believe
// ages out on the same clock an unmatched one would.
export const TRACK_CONFIDENCE_INITIAL = 0.3;
export const TRACK_CONFIDENCE_GAIN = 0.15;
export const TRACK_CONFIDENCE_DECAY = 0.1;

// ── Missile radar / guidance (systems/modules/*missile*.ts) ────────────────

// How many consecutive frames an STT missile lock survives with no return
// (chaff-masked, or the target out-turning the seeker) before it breaks
// (~0.5 s at 60 fps).
export const MISSILE_RADAR_MAX_MISSED_LOCK_FRAMES = 30;

// Seeker beam width (deg) once the missile radar is tracking. Wider than the
// ship's STT beam — a small dish on a missile cannot focus as tightly — but
// still a real gate the target can fall out of.
export const MISSILE_SEEKER_BEAM_DEG = 10;

// Signal ratio — relative to the noise floor every receiver is normalised
// against (data/signalPath.ts) — a return must carry for the seeker to act on
// it. Unlike the ship radar there is no probabilistic fade-in at the edge: the
// seeker re-tests every frame it is live, and detectionProbability's floor
// (RADAR_PFA) never reaches zero, so rolling it per frame for the length of a
// flight would eventually lock a hull with nothing left of it — the
// Monte-Carlo artefact Receiver.processHits exists to avoid. A set that dwells
// continuously is honestly modelled as the hard SNR gate it is: the seeker's
// own receiver either has the energy or it does not, and transients ride out
// on MISSILE_RADAR_MAX_MISSED_LOCK_FRAMES. 1 is the floor itself, and the
// seeker's rated range (entitySettings' ACTIVE_RADAR_RANGE) is quoted at *its
// own* beam width — no beamGain term, which would define the envelope against
// the ship radar's much wider reference beam and double-count a concentration
// the seeker's short rated range already embodies.
export const MISSILE_SEEKER_MIN_SIGNAL = 1;

// Maximum rate (deg/s) the seeker gimbal can slew while tracking. Much faster
// than the ship antenna, but finite: a hard cross-turn at short range can
// still drive the target off the seeker's beam.
export const MISSILE_SEEKER_SLEW_RATE_DEG_PER_SEC = 240;

// Missile age below this value is the boost phase: hold launch heading off the
// rail before steering.
export const MISSILE_BOOST_PHASE_MAX_AGE = 2;

// Extra motor seconds per second at full turn, scaled by the motor's steering load.
export const MISSILE_MAX_TURN_SURCHARGE = 0.75;

// A waypoint counts as reached within this distance (px).
export const VIM220_WAYPOINT_REACHED_DISTANCE_PX = 24;

// ── Infrared: signature, IRST, IR seeker (data/infraredPath.ts,
//    systems/modules/irst.ts, systems/modules/irSeeker.ts) ──────────────────
// Infrared is passive: nothing is transmitted, so nothing is warned (no RWR
// contact, ever) and nothing comes back but the target's own heat. Two things
// follow, and they are the whole difference from the radar. The budget is
// one-way, falling with range² (a point source's irradiance) rather than the
// echo's range⁴. And there is no range measurement: an IR sensor sees *where
// in angle* a hot thing is, never how far — so an IRST contact is a bearing.
//
// Intensities are ratios to a reference source: one cruiser at full
// throttle seen dead astern is 1. A sensor's rated range is quoted against
// that source, so a signal of 1 is exactly that source at exactly that range.

// What a warm hull radiates from every aspect with the engines cold: skin
// and radiators, no plume. A parked or coasting ship is nearly invisible.
export const IR_HULL_INTENSITY = 0.04;
// What the engines add at full throttle, seen from dead astern — the hot
// nozzle metal plus the plume. Scales with throttle and with the share of
// engines lit (a cold start's ship has none).
export const IR_PLUME_INTENSITY = 0.96;
// Share of the plume still seen from dead ahead: the hull hides the nozzles
// and most of the plume behind itself, only the plume's far end shows past
// it. So a ship coming at you is a tenth the target the same ship running
// away is - the reason a rear-aspect shot is the classic IR shot.
export const IR_PLUME_FRONT_VISIBILITY = 0.1;
// How sharply the plume comes into view as the aspect swings from nose to
// tail: 1 is a plain cosine blend, higher keeps it hidden across the beam
// and shows it mostly in the rear quarter, where the nozzles look at you.
export const IR_PLUME_ASPECT_EXPONENT = 1.5;

// Gas absorbs infrared far harder than it absorbs the radar's band: one-way
// optical depth per px of path through density 1.0, against the radar's
// gasCloudSettings.ATTENUATION_PER_PX (0.008). Through the middle of a
// default cloud (280 px at density 0.8) exp(-280 x 0.8 x 0.03) leaves 0.1 %
// of the heat, and with a range² law that cuts a sensor's reach to about
// 3 % - blind, where the radar keeps ~40 % of its range. Clipping the edge
// (80 px) still costs well over half the reach.
export const IR_GAS_ATTENUATION_PER_PX = 0.03;

// IRST: range (px) at which the reference source sits exactly at the
// detection threshold. Longer than the radar's ring - a hot tail is visible a
// long way - but a nose-on contact at full throttle is seen only to ~0.37 of
// it, and a ship at stop to 0.2.
export const IRST_RATED_RANGE_PX = 900;
// Signal (ratio to the threshold the rated range is quoted at) a source
// must clear to be detected. A hard threshold, not a Pd roll: thermal
// emission is incoherent, so it does not scintillate the way a radar echo's
// coherent glint does; what an IR focal plane sees one frame it sees the
// next.
export const IRST_MIN_SIGNAL = 1;
// Field of regard (deg, full width) the sensor head can look across, centred
// on the nose. Narrow: an IR focal plane resolves fine angles because each
// element sees a sliver of sky, so covering a wide sector costs either many
// elements or a slow mechanical scan. This head buys its resolution with a
// small window - the pilot points the ship to search, and a lock breaks when
// the source drifts out of it.
export const IRST_FIELD_OF_REGARD_DEG = 20;
// Ticks per scan of the field of regard: the search picture refreshes this
// often. A locked contact is tracked every tick (it has the head to itself).
export const IRST_SCAN_FRAMES = 20;
// Angular resolution (deg): two sources closer in bearing than this fall on
// one detector element and are one contact, at their heat-weighted bearing.
export const IRST_RESOLUTION_DEG = 0.5;
// Bearing gate (deg) a scan's detection must fall in to update a contact.
export const IRST_BEARING_GATE_DEG = 4;
// Scans without a detection before a search contact is dropped.
export const IRST_MAX_MISSED_SCANS = 2;
// Instantaneous field of view (deg, full width) of the tracking head once
// locked: it follows the source inside this window around its prediction.
export const IRST_TRACK_FOV_DEG = 3;
// Ticks without the source in the tracking window before the lock breaks.
export const IRST_LOCK_BREAK_FRAMES = 30;

// IR seeker (VIM-90): range (px) at which the reference source is exactly
// at the seeker's threshold. Short - a small uncooled-optics seeker sees a hot
// tail to here, a nose-on target only to ~150 px, a ship at stop to ~80 px.
export const IR_SEEKER_RATED_RANGE_PX = 400;
// Seeker detection threshold, as IRST_MIN_SIGNAL.
export const IR_SEEKER_MIN_SIGNAL = 1;
// Instantaneous field of view (deg, full width). Uncaged on the cue (the
// radar's STT line of sight or the IRST lock) it must find the source inside
// this window - "tone" - or the round is not released.
export const IR_SEEKER_FOV_DEG = 6;
// Gimbal limit (deg off the missile's nose, either side).
export const IR_SEEKER_GIMBAL_DEG = 45;
// Track rate (deg/s) the seeker head can slew at.
export const IR_SEEKER_SLEW_RATE_DEG_PER_SEC = 60;
// Ticks without a source in the seeker's window before it gives up and the
// missile flies on ballistic.
export const IR_SEEKER_LOST_FRAMES = 20;
// Proportional navigation: the missile turns N times the line-of-sight
// rate the seeker measures. Needs no range and no target velocity - only the
// angle, which is all an IR seeker has. 3-5 is the textbook band.
export const IR_PN_NAVIGATION_CONSTANT = 4;
// (The airframe's turn-rate limit on what PN may command is part of the
// flight envelope: missileSettings['VIM-90'].TURN_SPEED, in deg/s.)

// ── RWR receiver (systems/modules/rwr.ts) ──────────────────────────────────

// How long (ms) to keep a contact alive without a refresh signal.
export const RWR_CONTACT_TTL_MS = 2500;

// Revisit interval (ms between main-beam paints) at or below which the RWR reads
// an emitter as tracking us while it scans. A TWS leg is 45–48 ticks (750–800 ms) and
// an RWS leg 60 (1000 ms); the line is drawn between them. A listener at the
// edge of the sector hears one paint per two legs and is read as searched.
export const RWR_TWS_REVISIT_MS = 870;

// How closely an RWR can say which way an emitter lies (deg). The simulated
// receiver reports an exact bearing; a real direction-finding array is good to
// a few degrees. Used only to decide whether a warning could be a flight
// member's own radar: an emitter inside this cone of a wingman's datalinked
// position is taken to be the wingman. A hostile hiding exactly behind the
// wingman's bearing is masked by the same rule - the real limitation.
export const RWR_BEARING_ACCURACY_DEG = 5;

// ── Flight datalink (systems/modules/flightDatalink.ts) ────────────────────

// A radar track is declared "friendly" when it lies within this distance of a
// flight member's PPLI position (px), plus the ground that member has covered
// since the track was last refreshed (PPLI_SCAN_LAG_MS). This base part
// swallows everything between a member's true centre and where its track can
// sit at one instant: the echo comes from the nearest hull surface (up to
// ~14 px off centre) and the measurement jitters (up to
// RADAR_MEASUREMENT_JITTER_MAX_PX = 55 px at the noise floor). A radius short
// of that lets the odd outlying track slip through as a "hostile" sitting on
// the wingman - which an AI would then lock and shoot. The price is that a
// real hostile this close to the wingman is waved through as friend too.
export const PPLI_CORRELATION_PX = 70;

// A search track is refreshed once per sweep leg and smoothed by an alpha-beta
// filter, so it describes where the member was up to a sweep or two ago
// while the PPLI is current; the correlation gate widens by the member's
// speed times this (ms). One RWS leg (a 60 degree cone stepped 1 degree a
// frame is 60 frames, a second at 60 fps) for the refresh period, about as
// much again for the filter's lag on a manoeuvring wingman.
export const PPLI_SCAN_LAG_MS = 2000;

// A PPLI report older than this is not trusted (ms): the member has been
// destroyed or its terminal has gone quiet, and the last position it gave is
// no longer where anything friendly is. A few frames of slack at 60 fps.
export const PPLI_STALE_MS = 500;

// A member shares a surveillance track on the link only once it has matured
// (scans). A one-scan track is as likely a thermal false alarm as a ship, and
// a flight that sorted its targets on false alarms would fly at noise. Matches
// the age at which the AI trusts a track enough to lock or shoot it.
export const LINK_TRACK_MIN_AGE_SCANS = 2;

// A shared track older than this is dropped from the picture (ms). Every
// member republishes each frame, so a track that stops being refreshed is one
// its owner no longer holds (lost, destroyed, gone to EMCON): a launch on it
// would be a launch on a ghost. A few frames of slack at 60 fps.
export const LINK_TRACK_STALE_MS = 500;

// Two shared tracks are one target when they lie within this distance (px) -
// the tracking computer's association gate (TRACK_GATE_RADIUS_PX). Two radars
// measuring one ship disagree by their jitter (up to
// RADAR_MEASUREMENT_JITTER_MAX_PX each) plus the ground it covered between
// their sweeps, which sits well inside the gate. Inside one radar the gate no
// longer merges a resolved pair (association is one-to-one), but across the
// link it still does: two tracks this close are one group to the flight,
// which is what lets the sort treat a close pair as a single thing to shoot at.
export const LINK_TRACK_CORRELATION_PX = TRACK_GATE_RADIUS_PX;

// ── IFF (systems/modules/iffInterrogator.ts) ───────────────────────────────

// Transmit strength of the interrogation and of the transponder's reply, each
// on the one-way emission scale of data/signalPath.ts (emissionSignal's
// `gain`; 1 is a plain search pulse). Both legs are one-way - the
// interrogation only has to be heard by the transponder, the reply only by
// the interrogator - which is why IFF reaches out further than the echo of
// the very ship it is asking about.
export const IFF_INTERROGATION_POWER = 1;
export const IFF_REPLY_POWER = 1;

// Signal ratio (1 = the receiver's floor) a leg must clear to be decoded. A
// reply is a coded pulse train matched against a known code, not a spike to
// be told apart from noise, so a leg is heard or not - there is no fading
// detection probability to roll. With the powers above this puts the edge of
// IFF at ~1.7x the rated range (the same horizon a search pulse is warned at),
// well past the ring the scope draws.
export const IFF_DECODE_SIGNAL = 1;

// Narrowest the interrogation beam steered at a track gets (deg). A
// transponder inside it hears the question, whichever ship that track really
// is - the question goes at a bearing, not at a hull. Close in the beam widens
// to cover the whole reply gate (IFF_GATE_CROSS_RANGE_PX) at the track's range.
export const IFF_BEAM_WIDTH_DEG = 6;

// Gate a reply must fall in to be attached to a track: this far in range and
// this far across the line of sight (px both - a bearing error subtends more
// ground the further out the track is, so the gate is quoted as the ground it
// covers, not as an angle). Wide, like PPLI_CORRELATION_PX and for the same
// reasons: a track is a filtered, up-to-a-sweep-old estimate of where the hull
// was, off the hull's centre by the echo's own measurement jitter (up to
// RADAR_MEASUREMENT_JITTER_MAX_PX = 55 px at the noise floor) and a hull's
// half-length. A gate short of that mislays the reply of a perfectly good
// friend. The price is the classic one: a reply is matched to a track by this
// geometry alone, never by who sent it, so a friend inside the gate of a foe's
// track makes that track read friendly.
export const IFF_GATE_RANGE_PX = 100;
export const IFF_GATE_CROSS_RANGE_PX = 100;

// How long an interrogation result stands (ms) before the track goes back to
// 'not interrogated'. A track can split, swap hulls or lose a transponder
// without the radar noticing, so an old answer is not trusted: the next
// interrogation has to renew it.
export const IFF_STATE_VALID_MS = 8000;

// Minimum gap (ms) between two interrogations by the player: the
// interrogator's transmit/listen cycle.
export const IFF_COOLDOWN_MS = 1500;

// How long (ms) a track must stay in the picture before the scope offers
// "IFF [I]". Keeps the label from flickering on tracks that vanish at once.
export const IFF_HINT_DELAY_MS = 1500;

// An AI radar interrogates its whole picture this often (ms), and only tracks
// at least this old (scans): a one-scan track is as likely a thermal false
// alarm as a ship and not worth a question.
export const IFF_AUTO_INTERVAL_MS = 2000;
export const IFF_AUTO_MIN_AGE_SCANS = 2;

// A transponder this close (px) to a flight mate's PPLI position is that mate,
// and its reply is not counted: the datalink already accounts for it.
export const IFF_MATE_PPLI_PX = 5;

// Scope marks (renderer/radarRenderer.ts): a
// track that answered is drawn blue with a ring; one that was asked and did
// not answer is framed amber - unknown, to be treated as hostile.
export const IFF_FRIENDLY_COLOR = 0x4da6ff;
export const IFF_UNKNOWN_COLOR = 0xffb000;
export const IFF_MARK_RING_RADIUS_PX = 11;

// ── Jammer (systems/modules/jammer.ts, renderer/radarRenderer.ts) ──────────

// The jammer runs for JAMMER_DURATION_MS, then sits on cooldown until
// JAMMER_COOLDOWN_MS have elapsed from activation. The usable gap between
// bursts is cooldown minus duration.
export const JAMMER_DURATION_MS = 10000;
export const JAMMER_COOLDOWN_MS = 20000;

// Full cone width (deg) projected ahead of the jamming ship. An enemy emitter
// must sit inside this cone and within radar range for returns to be spoofed.
export const JAMMER_CONE_DEG = 20;

// How loud a jamming burst is: the signal ratio it delivers at a victim at
// the *rated range* away, where a reference hull's echo is exactly 1 — in
// other words, J/S against a reference echo at that range (see jammerSignal
// in data/signalPath.ts). The contest itself needs no more constants: the
// echo's energy grows as the fourth power of closing range while the jammer's
// noise only falls off as its square, so any jammer sized like this one
// rewrites a sweep out at the ring and loses outright — burn-through — to a
// close or large contact.
export const JAMMER_POWER = 12;

// Magnitude of the random bearing/range offset applied to a spoofed return.
// The same offset is reused for every hit in a sweep so the fake returns
// cluster into one coherent false track, and it is re-rolled on each activation.
export const JAMMER_ANGLE_ERROR_MIN_DEG = 8;
export const JAMMER_ANGLE_ERROR_MAX_DEG = 25;
export const JAMMER_DISTANCE_ERROR_MIN_PX = 60;
export const JAMMER_DISTANCE_ERROR_MAX_PX = 180;

// How much of the noise floor one unit of jamming is worth to a *lock*, which
// is not spoofed but drowned (jammedDetectionProbability in data/signalPath.ts).
// Above 1 because a tracker needs more than to see its echo: range and angle are
// read off its shape, so it must stand clear of the burst by a margin. This is
// the knob for where a lock burns through: raise it and the burst breaks locks
// closer in. At 3 a nose-on fighter's lock breaks in the outer part of the ring
// and rides the burst out in the inner half.
export const JAMMER_MASKING_FACTOR = 3;

// Cone-readout colours for the HUD status line: a live burst, the cooldown,
// ready, and the standby the radar substitutes while the transmitter is off
// (EMCON — a jamming burst cannot be triggered, it is itself an emission).
export const JAMMER_HUD_ACTIVE_COLOR = '#ff3030';
export const JAMMER_HUD_COOLDOWN_COLOR = '#888888';
export const JAMMER_HUD_READY_COLOR = '#00ff00';
export const JAMMER_HUD_STANDBY_COLOR = '#ffff00';

// ── Radar world renderer (renderer/radarRenderer.ts) ───────────────────────

// Radius of VIM-220 waypoint markers in world pixels.
export const VIM220_WAYPOINT_MARKER_RADIUS_PX = 5;

// Waypoint markers are pentagons.
export const VIM220_WAYPOINT_MARKER_SIDES = 5;

// Side length for RWS/STT square contact markers.
export const RADAR_CONTACT_MARKER_SIZE_PX = 10;

// Length of the rendered track velocity vector.
export const RADAR_TRACK_VECTOR_LENGTH_PX = 20;

// Number of past track positions retained and drawn as a fading dot trail.
export const RADAR_TRACK_HISTORY_LENGTH = 7;

// Radius of each track-history trail dot.
export const RADAR_TRACK_HISTORY_DOT_RADIUS_PX = 1.5;

// Length of the perpendicular caps on the selected missile max-range indicator.
export const MISSILE_RANGE_CAP_LENGTH_PX = 12;

// IRST marks on the scope: a bearing line, never a point - the sensor has no
// range to put one at. Amber, apart from the radar's green and the IFF blue.
export const IRST_COLOR = 0xffa040;
// Where the line starts, as a fraction of the ring's radius out from the
// ship, so it does not bury the own-ship symbol.
export const IRST_LINE_INNER_FRACTION = 0.12;
// Size (px) of the tick the locked line ends in, just outside the ring.
export const IRST_LOCK_TICK_PX = 10;

// ── Receiver video ring (renderer/receiverVideoRenderer.ts) ────────────────
// The receiver's raw output drawn as a ring around the ship: bearing around
// the circle, received power (S/N in dB) as how far the trace swings off it.

// Radius of the ring's base circle — the 0 dB line, where received power
// equals the noise floor.
export const RECEIVER_VIDEO_RADIUS_PX = 140;

// Angular width of one sample on the ring.
export const RECEIVER_VIDEO_BIN_DEG = 2;

// Radial deflection per dB of received power.
export const RECEIVER_VIDEO_PX_PER_DB = 2.5;

// Power range the trace can show, in dB relative to the noise floor. Below
// the floor is noise dipping under its mean; the top is a contact close in.
export const RECEIVER_VIDEO_MIN_DB = -10;
export const RECEIVER_VIDEO_MAX_DB = 40;

// Display-only boost applied to the echo (not to the noise) before it is
// drawn, in dB. Not physics: the detector never sees it. A search-mode echo
// near the ring sits a few dB under the floor per pulse, and adding 0.4 to a
// noise mean of 1 moves the trace barely a pixel or two — real, but lost in
// the grass. This is the scope's "video gain" knob turned up so the lesson
// (an echo pushes the trace out at its bearing, harder as it closes) reads
// in RWS/TWS too. 0 = the honest picture.
export const RECEIVER_VIDEO_ECHO_GAIN_DB = 10;

// Opacity of the trace outside the sector the antenna can look into. No echo
// can arrive from there, so it is shown as faint receiver noise only — kept
// rather than cut so the ring still reads as a ring. 0 = crop it entirely.
export const RECEIVER_VIDEO_OFF_SECTOR_ALPHA = 0.2;

// Phosphor persistence: the fraction of last frame's noise that carries over
// into this frame's, so the noise reads as grass instead of flicker. 0 =
// a fresh draw every frame.
export const RECEIVER_VIDEO_PERSISTENCE = 0.75;

// ── Radar HUD renderer (renderer/interfaceRenderer.ts) ─────────────────────

// Desired RWR screen image height in fixed-screen HUD pixels.
export const RWR_WIDGET_HEIGHT_PX = 270;

// Margin of the RWR widget from the bottom-left viewport corner, in screen px.
export const RWR_WIDGET_MARGIN_PX = 20;

// Spacing between ship-local radar buttons.
export const RADAR_BUTTON_SPACING_X_PX = 12;
export const RADAR_BUTTON_SPACING_Y_PX = 6;

// Distance from the ship center to the speed-button stack.
export const SPEED_BUTTON_OFFSET_X_PX = 120;

// Vertical offsets for warning text stacked above the ship.
export const RADAR_WARNING_OFFSET_Y_PX = -100;
export const LOCK_WARNING_OFFSET_Y_PX = -140;
export const SHOT_REFUSED_OFFSET_Y_PX = -180;
export const SHOT_REFUSED_HINT_OFFSET_Y_PX = -212;
// How long a refused-shot reason stays on the HUD.
export const SHOT_REFUSED_SHOW_MS = 2000;

// RWR contact marker sizing. The marker radius is relative to the widget size.
export const RWR_MARKER_RADIUS_FACTOR = 0.35;
export const RWR_CONTACT_DIAMOND_SIZE_PX = 8;
// A missile on the RWR (rwr.ts threat library): a red triangle, apex pointing
// at the emitter, with the missile's number beside it in segment digits —
// drawn as vector strokes, like the rest of the scope's symbology.
export const RWR_MISSILE_TRIANGLE_SIZE_PX = 10;
export const RWR_MISSILE_DIGIT_HEIGHT_PX = 10;

// Pulsing red locked-contact flare on the RWR widget.
export const RWR_THREAT_PULSE_TIME_DIVISOR_MS = 120;
export const RWR_THREAT_BASE_RADIUS_PX = 7;
export const RWR_THREAT_FLARE_RADIUS_PX = 7;
export const RWR_THREAT_MIN_ALPHA = 0.45;
export const RWR_THREAT_ALPHA_RANGE = 0.55;
export const RWR_THREAT_SPIKES = 8;

// ── Terrain mapping (systems/modules/terrainMapper.ts) ─────────────────────
// Asteroids are painted like a ground-mapping radar, not tracked: raw beam
// returns persist briefly (phosphor decay) and render as speckled resolution
// cells with a radar shadow cast away from the antenna.

// How long a terrain return stays on screen before fading out entirely.
export const TERRAIN_SAMPLE_TTL_MS = 5000;

// Cap on stored terrain returns (oldest dropped first).
export const TERRAIN_MAX_SAMPLES = 600;

// Azimuth and range resolution of the mapping picture (RADAR_BEAM_WIDTH_DEG,
// RADAR_PULSE_LENGTH_PX, in the Antenna section above — shared with the
// tracking computer's resolution cell, it is the same beam and the same
// pulse): one echo smears across this much bearing (wider in px the further
// out it is) and is drawn stretched at least this far behind the surface in
// range. With the antenna stepping ANTENNA_SWEEP_STEP_DEG per frame,
// neighbouring returns overlap into a continuous band instead of a chain of
// dots.

// Bloom: a surface facing the antenna square-on echoes far harder than one
// caught at a grazing angle, and a strong echo saturates the receiver so the
// scope video stays lit past the true range extent - the paint smears deeper
// into the shadow. Extra depth (px) behind a surface at normal incidence;
// it falls off with the cosine of the incidence angle towards the limbs.
export const TERRAIN_BLOOM_DEPTH_PX = 30;

// How unevenly that bloom wanders along the surface (0 = uniform, 1 = wildly
// lumpy). Modelled as a slow random walk from one return to the next, so the
// depth of the paint varies organically rather than tracing the hull shape.
export const TERRAIN_BLOOM_ROUGHNESS = 0.5;

// Speckle: the echo of a rough surface is the sum of many scatterers with
// random phase, so a cell lights up as grainy dashes of random brightness
// with gaps rather than a solid patch. Dashes per pulse length of depth (a
// deeper, bloomed return gets proportionally more), the longest dash (px,
// tangential to the beam), and the fraction of scatterers too faint to
// register at all.
export const TERRAIN_SPECKLES_PER_PULSE_LENGTH = 8;
export const TERRAIN_SPECKLE_LENGTH_PX = 5;
export const TERRAIN_SPECKLE_DROPOUT_PROB = 0.25;

// Within a cell a dash sits mostly behind the leading edge but a little in
// front of it — the leading edge's own range jitter, as a fraction of the
// cell's depth. Dash length and brightness vary around the nominal speckle
// (a minimum plus a random span), and brightness dims toward the tail.
export const TERRAIN_SPECKLE_LEADING_JITTER = 0.15;
export const TERRAIN_SPECKLE_LENGTH_MIN = 0.3;
export const TERRAIN_SPECKLE_LENGTH_SPAN = 0.7;
export const TERRAIN_SPECKLE_INTENSITY_MIN = 0.35;
export const TERRAIN_SPECKLE_INTENSITY_SPAN = 0.65;
export const TERRAIN_SPECKLE_TAIL_FADE = 0.7;

// Floor of the bloom random walk (TERRAIN_BLOOM_ROUGHNESS above; the cap is
// 1) — how shallow the paint can wander between two returns on one surface.
export const TERRAIN_BLOOM_LUMP_MIN = 0.25;

// Radar shadow behind the mapped surface. Returns are binned by bearing from
// the antenna and each bin is filled once, from its nearest return out to the
// display range, so the shadow is one flat tone whatever the distance.
export const TERRAIN_SHADOW_BIN_DEG = 1;
export const TERRAIN_SHADOW_ALPHA = 0.45;

// ── Clutter / CFAR (systems/modules/cfarDetector.ts) ────────────────────────
// Ground and volume clutter as a locally raised noise floor, and the
// cell-averaging CFAR detector that measures it. Scoped to the search
// picture (RWS/TWS) — STT already runs on a boosted, narrow-beam signal and
// stares rather than building up a picture of the ground around it, so
// wiring clutter into it would mean solving lock-maintenance interactions
// this pass was not about.

// World-space cell size (px) clutter is logged and averaged at. Deliberately
// not the anisotropic resolution cell ship returns use
// (RADAR_BEAM_WIDTH_DEG/RADAR_PULSE_LENGTH_PX, sameResolutionCell in
// data/signalPath.ts): clutter belongs to a place, not to how far away the
// antenna's momentary view of that place can resolve it, so a flat px grid
// is the honest simplification here.
export const CLUTTER_CELL_PX = 40;

// How long a logged clutter cell survives without being refreshed. Terrain
// is swept again every leg (a few seconds), gas drifts on its own clock —
// long enough that a cell does not flicker in and out between sweeps, short
// enough that clutter follows a drifting gas cloud rather than marking where
// it used to be.
export const CLUTTER_SAMPLE_TTL_MS = 8000;

// Clutter density a single terrain hit deposits at its cell — ground clutter
// off a solid body, strong and reliable, so a contact right against a rock
// is genuinely hard to pull out rather than merely inconvenient.
export const CLUTTER_TERRAIN_DENSITY = 1.5;

// Clutter density inside the full gas capsule — volume
// clutter, real but more diffuse than a hard surface's, so gas raises the
// floor without making a contact inside it nearly as hopeless as one sitting
// on a rock.
export const CLUTTER_GAS_DENSITY = 0.6;

// Clutter density a chaff echo deposits at its cell. Chaff *is* volume
// clutter — dipoles hanging motionless where they were thrown — and denser
// than gas: a cloud is meant to fill the cells around it with energy. Being
// motionless, it fills them at zero Doppler, which is what makes it the
// clutter a beaming target can hide in (DOPPLER_* below).
export const CLUTTER_CHAFF_DENSITY = 1.0;

// ── Doppler clutter filter (cfarDetector.ts notchGain, signalPath.ts) ───────
// Every echo comes back carrying the radial speed of whatever reflected it —
// the reflector's own velocity along the line of sight, a property of the
// echo exactly as its range is. Terrain, gas and chaff sit still, so all the
// clutter in the game lives at zero radial speed. Where the clutter map knows
// there is clutter (density at least MTI_ACTIVATION_DENSITY), the search
// processor switches a clutter filter into that cell — the clutter-map
// controlled MTI of a real set, which only filters where it has to so it does
// not throw away tangential targets in clear space for nothing. The filter is
// a notch around zero radial speed: an echo moving along the line of sight
// passes, an echo that is not — a hull flying square across the beam, the
// "beam" or "notch" manoeuvre — is attenuated with the clutter it sits among.
// The rejection is finite, so the range law still buys burn-through: a
// notching hull close enough in is seen anyway.
//
// Width (1σ) of the notch, in ship-speed units (px per physics step, as
// playerShipSettings.SPEED). At cruise (0.1) a hull has to keep its radial component
// within about half this of zero to sit deep in the notch, i.e. hold the beam
// within ~15° — and a hull far out, whose echo has less margin to lose, is
// notched across a wider band of aspects than one close in.
export const DOPPLER_NOTCH_WIDTH = 0.05;
// Fraction of the echo energy that survives at exactly zero radial speed —
// the filter's clutter rejection, here 30 dB. Enough to make a notching hull
// vanish from search across most of the ring; not so much that a contact
// sitting still beside a rock at knife range disappears.
export const DOPPLER_NOTCH_FLOOR = 0.001;

// Side length (in cells) of the CFAR reference window averaged around a
// tested point — must be odd, so the tested cell sits at its exact centre
// and is excluded as the guard cell (CfarDetector.localDensity).
export const CFAR_REFERENCE_CELLS = 5;

// How strongly the averaged local clutter density raises the noise floor —
// the CFAR threshold's "α". A density of 1 (a single terrain-strength cell,
// unaveraged) at this factor roughly doubles the signal a return needs to
// clear the floor; the reference-cell average in practice dilutes that
// unless clutter genuinely surrounds the point, not just brushes past it.
export const CFAR_THRESHOLD_FACTOR = 1.0;

// Chance an empty cell the beam sweeps reports a contact anyway — receiver
// noise alone crossing the (clutter-raised) threshold, at the same
// Pd(0) = RADAR_PFA the detection curve in the signal-path section is built
// around, applied to a *specific* cell rather than to a real echo. Rolled
// once per ray by the detector itself (CfarDetector.rollFalseAlarm),
// deliberately its own tunable rate rather than RADAR_PFA reused directly:
// this radar has one ray's worth of cell to offer per frame, not the many a
// real set's Pfa is spread across (see the realism roadmap's sampling item),
// so the two numbers are free to answer different questions — how readily a
// real, if faint, echo is believed, versus how often the picture sparkles
// with nothing there at all.
export const RADAR_FALSE_ALARM_RATE = 0.0006;

// ── Engineering console (data/engineeringLog.ts, renderer/engineeringConsole.ts) ──
// The narration of the signal path: every budget the sim already computes,
// printed as a line. None of it feeds back into a detection outcome.

// How far back the event log reaches (ms): the post-mortem at a verdict
// replays the last minute, and nothing older is kept.
export const ENGINEERING_LOG_WINDOW_MS = 60000;

// Hard ceiling on retained events, whatever the window: an STT lock narrates
// every half second, a busy search picture more. Oldest dropped first.
export const ENGINEERING_LOG_MAX_EVENTS = 800;

// How often a staring (STT) radar repeats an unchanged verdict (ms). STT runs
// one dwell per frame, 60 a second; a line each would bury the console. A
// verdict that changes (detected to rejected, servo saturated to caught up)
// is narrated at once, an unchanged one only this often.
export const ENGINEERING_STT_REPEAT_MS = 500;

// Dwells of per-contact history kept on a track (Track.scanLog), oldest
// dropped. A search sweep is one dwell, an STT frame is one: 24 spans the
// last two dozen sweeps of a search picture, or the last 0.4 s of a lock.
export const TRACK_SCAN_LOG_LENGTH = 24;

// Lines the console shows of the log, and of a contact's page.
export const ENGINEERING_CONSOLE_LINES = 14;
export const ENGINEERING_CONSOLE_CONTACT_LINES = 8;

// ── MTI / radial velocity (systems/modules/trackingComputer.ts) ─────────────
// Two layers against clutter, the way a real set stacks them. The signal-level
// one is the Doppler clutter filter (DOPPLER_* in the clutter section): each
// echo carries its reflector's radial speed, and a notch takes out what sits
// still among clutter. This one is the track-level stand-in that came first —
// scan-to-scan area MTI, which judges motion from the track's own fitted
// course rather than from any single echo. The tracking computer already
// fits every track's course and speed across scans, so the radial rate a
// contact shows (its fitted velocity projected on the line of sight) is real
// measured information, and clutter is the one thing that has none of it. The
// gate is scoped to the search picture (RWS/TWS) exactly like CFAR: STT
// stares with a boosted narrow beam and maintains a lock, it does not build a
// picture, so there is nothing for an MTI notch to protect.
//
// What it buys, on top of CFAR's amplitude threshold: a contact parked in
// significant clutter is rejected as clutter itself — no radial rate, no
// acceptance, and it never holds a stable track — while the same hull running
// in or out fast enough to outrun its own glint (MTI_RANGE_GLINT_PX) lifts
// out of the same clutter, because its echo carries the radial rate the
// static clutter lacks. A contact crossing tangentially sits in the
// notch too: that is a real MTI's blind speed, not a bug, and it is the
// radar-relative geometry the gate is honestly allowed to know.

// Mean clutter density (the units CfarDetector deposits and averages) a
// contact must sit in before its motion is judged at all — below it there is
// no clutter worth rejecting, so the notch is silent and every contact is
// accepted on the amplitude test alone. The figure is calibrated to what the
// map actually holds beside a rock: a convex body echoes from its near rim
// only, so its silhouette deposits across just a few cells and a hull one to
// two cells away reads ~0.1-0.2 mean density — well below CLUTTER_TERRAIN_
// DENSITY's raw 1.5 at the rock's own surface, and far above what diffuse gas
// spine samples accumulate (~0.06), so ground clutter notches a parked hull
// while volume clutter never masks a stationary contact the way ground
// clutter legitimately does.
export const MTI_ACTIVATION_DENSITY = 0.1;

// The notch's centre is the clutter's own radial rate — zero: static terrain
// moves not at all, so the blind speed is the minimum radial rate a contact
// can show and still be believed. That is the same number as the reported
// course's minimum detectable velocity (TRACK_MIN_COURSE_SPEED_PX, scaled by
// range the way reportCourse scales it) — one threshold doing both jobs, the
// way a real set's MDS serves both the display and the MTI filter.
//
// Range glint, in px: how far a motionless hull's echo wanders along the line
// of sight from sweep to sweep, and so how far a contact has to move across
// the MTI baseline before a scan-to-scan comparison can call it moving. A real
// notch is as wide as the clutter spectrum it has to swallow; here the spread
// a motionless echo shows comes from the hull itself. A sweep catches a hull
// on one or two of its scatterers, and which ones changes every sweep: a
// cargo hull bow-on at ~340 px jumps between its nose (310) and its middle
// (330-340). A least-squares line through four such samples can fit up to
// 4/3 of that 30 px spread as displacement, so 40 px keeps the biggest hull
// in the notch when parked. Divided by the baseline's span (three updates in
// search) it puts the notch at ~13 px per sweep, against a blind speed of
// ~1.5: a contact at cruise (~6 px per sweep) does not outrun its own glint
// inside a four-sweep baseline and stays in the notch while it is in
// clutter. That is the cost of measuring across scans; the Doppler clutter
// filter, which reads each echo's own radial speed, lifts a hull with any real
// closure out on the first dwell — the two layers disagree only for a slow
// hull, where the track-level one is the stricter.
export const MTI_RANGE_GLINT_PX = 40;

// ── Support dish radar (entities/dishRadarStation.ts) ──────────────────────
// A stationary early-warning dish on an asteroid: it drives the standard Radar
// in 'dome' mode (full 360° cover) at long range, and datalinks its tracks to
// the player (contacts drawn cyan, bearing available on request over comms).

// Detection range (px) of the support dish radar.
export const SURVEILLANCE_RANGE_PX = 2000;

// Colour of the shared datalink picture (contacts + coverage ring + sweep line),
// distinct from the player radar's own green returns.
export const DATALINK_COLOR = 0x00aeef;

// Colour of what the dish reads off the enemy's own net (claims, not echoes).
export const INTERCEPTED_NET_COLOR = 0xff8c1a;
// Share of a datalink transmission that must get through the gas for the dish to
// read it. One way, and a short burst: below this it is noise.
export const INTERCEPT_MIN_TRANSMISSION = 0.3;

// ── Decoys ───────────────────────────────────────────────────────────────────
export const decoySettings = {
    COUNT: 5,                 // how many the player carries
    RADIUS: 50,               // px at full bloom
    BLOOM_MS: 500,
    DENSE_MS: 2000,
    DRIFT_FRACTION: 0.15,     // fraction of the dispensing hull's velocity
    FINAL_RADIUS_FACTOR: 1.4,
    LIFETIME_MS: 8000,        // how long a cloud lingers before dissipating
    // A chaff cloud is a swarm of dipoles spread through a volume — volume
    // clutter, not a point target. What a radar sees of it is only the part
    // that falls inside one resolution cell (RADAR_PULSE_LENGTH_PX deep,
    // RADAR_BEAM_WIDTH_DEG across), and the cross-range side of that cell is
    // R·θ: it widens with range. So the cloud's echo per cell grows linearly
    // with range, while a hull's echo is a point target's and does not — far
    // out the cloud swamps the hull it shares a cell with, close in the hull
    // out-reflects the slice of cloud beside it. That ratio is the chaff
    // burn-through (signalPath.chaffCellCrossSection).
    //
    // Range (px) at which the slice of cloud filling one cell reflects as much
    // as the reference hull (cross-section 1). Twice as far the cloud is twice
    // as bright per cell; half as far, half. The cell stops widening once it is
    // as wide as the cloud itself, so there is a ceiling far beyond the ring.
    BURN_THROUGH_REF_PX: 3500,
    // Fraction of the pulse energy that survives one crossing of the cloud. Real
    // chaff is mostly empty space: it reflects, it does not wall off. A hull
    // behind the cloud is still lit and still answers — weaker, twice over (out
    // and back) — and it is the contest in the tracking gate between that echo
    // and the cloud's that decides whether a lock walks off onto the chaff.
    // At 0.64 about 40 % of a hull's echo gets back through; much above that
    // the screened hull stays louder than its chaff and a distant STT lock no
    // longer walks off.
    ONE_WAY_TRANSMISSION: 0.64,
    // Where a fresh cloud is centred, in px aft of the hull's edge. Chaff
    // blooms at the dispenser, so a new cloud shares the hull's resolution
    // cell — which is what lets it contest a lock at all: an STT range gate
    // only hears what lies within STT_RANGE_GATE_PX of the hull. A cloud laid
    // a cloud's width astern would sit outside the gate, and at short range
    // so much nearer the radar that the fourth-power range law, not the chaff,
    // would decide everything. The cloud wraps the dispensing ship too, so its
    // own radar looks out through it: the lock's gate is out at the target,
    // and the search picture is kept clean by the receiver's STC
    // (RADAR_STC_RANGE_PX) flattening the cloud's first, loudest cells and the
    // Doppler notch taking out what is left.
    SPAWN_AFT_PX: 10,
}

// ── Gas clouds (entities/gasCloud.ts, data/signalPath.ts) ────────────────────
// A gas cloud is an absorbing medium, not an obstacle: it has no collision body
// and never blocks a beam outright. It is a cost in the radar's energy budget —
// energy crossing it is lost exponentially with the distance travelled inside
// (Beer-Lambert), and the loss counts twice for a return because the echo has to
// come back out again. So a cloud does not hide a contact, it shortens the range
// at which the contact can be found: with enough signal left over — a close
// target, a big one, or a narrow beam's worth of concentration — the radar still
// sees straight through it, and it is only out at the edge of the budget that the
// contact flickers and then goes. The same absorption dims a warning receiver's
// view of the emitter, but only once, since nothing is coming back.
//
// Geometrically a cloud is a capsule: everything within RADIUS px of the spine
// running from its start point to its end point. That capsule is the single
// source of truth — the visual puffs are laid out along it, and the signal path
// measures its length against it.
export const gasCloudSettings = {
    RADIUS: 140,                // px — half-width of the capsule around the spine
    DENSITY: 0.8,               // 0..1 — how absorbing the medium is
    SPREAD_MS: 20000,           // time for the cloud to grow from its start point to its end point (0 = fully formed at spawn)
    // One-way optical depth added per px of path through density 1.0. Tuned so
    // the gas is a serious obstruction rather than merely annoying. A beam
    // crossing a default cloud through its middle (280 px at density 0.8) keeps
    // exp(-280 x 0.8 x 0.008) ≈ 17 % of its energy one way, and 3 % of it over
    // the round trip: against a fourth-power range law that pulls a 700 px radar
    // in to roughly 290 px through the core, and its RWR warning range in to
    // about 480 px. Clipping the edge is survivable (80 px of path still leaves
    // ~540 px of detection), and looking down the length of a long band is
    // hopeless, which is the whole point: the penalty is geometric, so the
    // counter is to change the geometry — or to close the range.
    ATTENUATION_PER_PX: 0.008,
    PATH_SAMPLE_PX: 8,          // step at which the signal path samples a beam to measure the distance inside a cloud

    // ── Appearance ──
    //
    // Two layers, because "thick" and "glowing" are different jobs and one
    // blend mode cannot do both. The BODY layer is NORMAL-blended and actually
    // occludes the starfield and the ships behind it, which is what makes the
    // cloud read as matter rather than as a light effect. The GLOW layer is a
    // sparser SCREEN pass laid on top for the luminous nebula edge — kept thin
    // on purpose, since SCREEN drives every channel towards white and too much
    // of it bleaches the core instead of colouring it.
    DEPTH: 5,                   // drawn over ships and radar marks (which sit at depth 0)
    COLOR: 0x6fe3b0,            // tint of every puff
    PUFF_TEXTURE_PX: 128,       // size of the generated soft radial-falloff sprite
    PUFF_SLICE_FACTOR: 0.30,    // spacing of puff slices along the spine, as a fraction of RADIUS
    MIN_SLICES: 6,              // floor, so a short cloud is still a cloud and not a few blobs
    MAX_PUFFS: 700,             // draw-call ceiling for a very long cloud (one texture, so they batch)

    BODY_PUFFS_PER_SLICE: 6,    // the mass; overlap is what reads as volume
    BODY_ALPHA: { min: 0.16, max: 0.34 },
    BODY_SIZE_FACTOR: { min: 0.8, max: 1.35 },  // puff diameter as a fraction of RADIUS

    GLOW_PUFFS_PER_SLICE: 2,    // the sheen on top of the mass
    GLOW_ALPHA: { min: 0.07, max: 0.16 },
    GLOW_SIZE_FACTOR: { min: 1.2, max: 1.9 },   // wider than the body, so it haloes the edge

    PUFF_LATERAL_SPREAD: 0.75,  // how far off the spine a puff may sit, as a fraction of RADIUS
    SWIRL_PX: 14,               // amplitude of the slow per-puff drift
    SWIRL_SPEED: { min: 0.00006, max: 0.00022 },  // rad/ms — desynchronised so the gas churns
    EDGE_FADE: 0.12,            // fraction of the spread over which a newly reached puff fades in
};
