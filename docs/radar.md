# Radar System

The radar is built as a chain of subsystems that mirror the signal path of a
real airborne fire-control radar. Each stage is its own module, so the data
flow reads the same way a real radar processes a return:

```
Antenna sweep ─▶ Emitter ─▶ (world) ─▶ Receiver ─▶ TrackingComputer ─▶ Renderer
                   │                                                        ▲
                   └─ emits RWR warning to other ships' RwrReceiver ────────┘
```

A single `Radar` instance is attached to every ship (`radar.attachTo(ship)`).
The player's radar additionally gets a `RadarRenderer` (injected by the ship
factory); target radars run the exact same tracking pipeline but render
nothing, so they can detect, track and shoot silently.

---

## The 700 px range is a display limit, not the radar's reach

`RADAR_DEFAULT_RANGE_PX` (700) is how far the scope **shows**. It exists to cut
down the chance of an older signal (a late echo from an earlier pulse) being
turned into a track on the picture, which is why real pulse radars limit their
displayed range too (range ambiguity). The sim does not model late echoes
themselves; the limit stands in for them.

Energy does not stop at the ring (`data/signalPath.ts`):

| Who | Path | Falls with | Beyond 700 px |
|---|---|---|---|
| Target's RWR | one way | range² | **Warns**, out to about 1.69x (~1180 px), with or without a track on the other side |
| Own radar | out and back | range⁴ | A big hull can still be detected, but is not drawn and cannot be shot at |

So a ship outside your ring can know you are looking at it while you see
nothing: your pulse reached it, but its echo was too weak to make it back. This
is intended.

The warning receiver is **one antenna** at the ship's position, not the hull.
A search beam passing over it is one intercept (one roll per passage, however
many rays strike the hull); a lock stares and is judged every frame. Its
threshold is sharp (`signalPath.isIntercepted`): it hears the transmitter's own
steady pulse train, not a faint fluctuating echo, so below the noise floor it
hears nothing and above it every passage, with no dice. In clear
space an RWS sweep is therefore heard out to about 1.69x rated range and not
beyond; gas pulls that in, and a sidelobe leak is only heard close in (under
~170 px).

## Modules

### `systems/radar.ts` — `Radar`
The sensor and orchestrator. Holds the current mode, owns the signal-path
subsystem instances, runs the per-frame `update()` and dispatches to
`updateRws()` or `updateStt()`. Also owns STT lock management and the
world-interrogation helpers (`nearestHit`, `illuminateRwr`, `detectJamming`).

Weapons are *not* its job — it delegates firing and missile concerns to
`FireControl`, supplying it the track picture each frame (and per shot). The
weapon-facing methods on `Radar` (`shoot`, `cycleLoadout`, `addVim220Waypoint`,
`clearVim220Waypoints`, `getActiveMissileRange`, `setLoadout`) are thin
forwarders to `FireControl`, kept so callers talk only to the radar.

Key collaborators it constructs/holds: `Antenna`, `Emitter`, `Receiver`,
`TrackingComputer`, `RwrReceiver`, `Jammer`, `FireControl`, `TerrainMapper`,
`CfarDetector`.

### `systems/fireControl.ts` — `FireControl`
The weapons system. The radar produces tracks; FireControl consumes them to
launch and guide missiles. It holds the weapon inventory (`LoadoutManager`), the
in-flight missiles and their `MissileGuidance`, and the VIM-220 mid-course
datalink (waypoint buffer + fade). It deliberately holds **no** radar/signal-path
state — the radar feeds it a per-frame `GuidanceContext` (STT track, live
entities, decoys) via `update()` and a per-shot `ShootContext` (owner ship, STT
track, tracks) via `shoot()`. The mode→weapon mapping (STT → VIM-177, TWS →
VIM-220) lives here. Also draws the live seeker cones; like the radar renderer,
that runs player-only (the renderer is injected via `setRadarRenderer`).

### `Antenna` (in `radar.ts`)
Models the mechanically/electronically scanned beam. Each frame it advances the
beam one step across the azimuth and reports `{ direction, sweepComplete }`.
`sweepComplete` flips true at each edge of the sweep — that is the cue to hand
the accumulated returns to the tracking computer. Azimuths: **RWS 60°**,
**TWS 45°**, **STT 60° cone** (the gimbal limit; the beam stares rather than
sweeps).

While tracking, `trackTo(commanded, delta)` drives the dish toward a commanded
bearing at `ANTENNA_SLEW_RATE_DEG_PER_SEC` and returns where it *actually*
ended up. The two diverge whenever the target's bearing rate beats the servo —
that lag is what lets a target out-turn a lock.

A narrower beam is not just a narrower cone: `beamGain()` in
`data/signalPath.ts` turns the *width itself* into more signal, normalised to
1 at RWS's 60° (the width the rest of the energy budget is quoted for). STT's
6° beam comes out to a gain of 10 — squared into `returnSignal` (transmit and
receive both cross the same narrow aperture), once into `emissionSignal` (a
listener only catches the transmit side) — which is why a lock holds through
conditions a search sweep would have lost the contact in.

`Antenna` is the mechanical dish: a reflector that physically points wherever
it is tracking, so `scanAngleDeg()` — how far the beam is steered off the
ship's own nose — always reads 0, and it pays nothing in gain for pointing
off-centre within its gimbal limits. `PhasedArrayAntenna` (same file) is the
other kind: `trackTo` snaps to the commanded bearing every frame with no
servo lag at all, but `scanAngleDeg()` reports the real offset, and
`scanLossFactor()` in `data/signalPath.ts` — the classic AESA cosine scan
loss — costs it gain and beamwidth for that offset the mechanical dish never
pays. `Radar`'s constructor takes either behind an optional `antenna` param
(default: mechanical); nothing in the current scenarios constructs the array
yet — it is ready infrastructure for a hull the campaign design has not
assigned, not a gap in a hull that exists.

### `modules/emitter.ts` — `Emitter`
Turns a beam direction into a `Pulse` (a ray, `Phaser.Geom.Line`, plus energy
and angle metadata). Searching casts one ray per frame — the target's extent is
reconstructed later from many single-ray hits accumulated across the sweep.
A staring STT beam has no sweep to accumulate over, so it is sampled by a fan of
rays at `STT_BEAM_RAY_SPACING_DEG` spanning the beam width instead. The emission
is also what *other* ships' RWR can detect.

### `modules/receiver.ts` — `Receiver`
Converts raw ray hit-points into `RadarReturn`s — but not one at a time.
`integrationGroups()` first clusters the raw hits one sweep-leg pass leaves
on one hull by the radar's own resolution cell (`sameResolutionCell()` — the
same anisotropic cell the tracking computer clusters returns by, so "which
hits are one look" and "can two contacts be told apart" share one physical
answer), then the group is accepted or dropped once. This matters because
`Pfa` never reaches exactly zero (below): testing several hits from the same
encounter independently would let a genuinely faint target eventually clear
the floor just by being rolled enough times, which is an artefact of the
test, not a real detection.

Each group's hits are summed, and the sum is divided by N to
`RADAR_INTEGRATION_GAIN_EXPONENT` (0.5) before the detection test: real
non-coherent integration buys roughly **√N** in effective SNR, not N — each
extra look is worth part of a hit, not a whole one. The group is accepted or
dropped on that effective signal (`returnSignal` in `data/signalPath.ts`)
against a Neyman-Pearson detection
curve — Swerling I's closed form, `Pd = Pfa ^ (1 / (1 + signal))`
(`detectionProbability`). `Pfa` (`RADAR_PFA`) sets how fast Pd climbs with
signal, and it is a hard floor, not just a knob: Pd is monotonically
increasing in signal, so no return, however faint, can ever score below it —
only approach it as signal goes to zero. That floor is also what makes a
**false alarm** possible: once per swept ray, `Radar.updateRws()` rolls
that same floor probability against an empty cell and, if it hits, drops a
phantom return at a random range along the beam's full reach — unlike a real
echo, receiver noise does not thin out with distance, so a false alarm is
exactly as likely at the far edge as close in. It is deliberately rolled at a
lower, separately-tuned rate (`RADAR_FALSE_ALARM_RATE`) than `Pfa` itself: a
real set spreads `Pfa` across thousands of range-Doppler-azimuth cells, this
one ray per frame, so using `Pfa` directly would flare a phantom on almost
every sweep leg. A false alarm's confidence and lifetime in the tracking
computer are exactly a real return's — nothing marks it as fake — so it fades
the same way a stray return would, off `TRACK_MAX_MISSED_SCANS` and decaying
`confidence`, rather than being filtered out by anything that knows it was
never real.

A detected return's reported position is also not exact: `measurementJitterPx`
adds Gaussian range/bearing noise scaled by `resolution / sqrt(2 · signal)`, so
a strong, close contact is nearly exact and a faint one at the edge of the
picture visibly wanders scan to scan — the accuracy half of detection theory,
distinct from the resolution question of whether two contacts can be told
apart at all (see the realism roadmap's resolution item).

The hull's own presented cross-section is not fixed either. `nearestHit()`
weights the width-based `crossSection()` measurement by `specularFactor()` —
how square-on the *specific facet struck* faces the beam, not just how much
of the silhouette is turned broadside — and `Receiver.scintillation()` then
multiplies a dwell's combined signal by a mean-1 random draw before the
detection test, so the same hull at the same aspect still returns a
different signal scan to scan. Both make a marginal contact fade in and out
in bursts across several sweeps, closer to how a real return actually
behaves than a single fixed number would.

Every echo the ship radar's receiver measures goes through its **sensitivity
time control** first (`signalPath.stcRangePx`, `RADAR_STC_RANGE_PX`): the
receiver gain ramps up with R⁴ over the first stretch after each pulse, so
inside that range an echo is no louder than the same reflector at the ramp's
end. Without it the two-way range law makes the first range cells absurd — a
chaff cloud blooming round the radar's own hull would echo hundreds of
thousands of times the noise floor, through any Doppler notch, and the radar
would track itself. The missile seeker has no STC; its job is the terminal
end.

The receiver also owns the way a return can be lost on the path rather than
at the target:

- `isAbsorbedByGas()` — a gas cloud (`entities/gasCloud.ts`) absorbs energy
  along the path instead of blocking it. Beer-Lambert: the surviving fraction
  is `exp(−2 · Σ pathLengthInside · density · ATTENUATION_PER_PX)`, doubled
  because the echo travels back out the same way. Because the penalty scales
  with how much gas is actually crossed, clipping a cloud's edge is cheap and
  looking down the length of a band is hopeless — the counter is to change the
  geometry, not to out-power it. Applied to ship *and* terrain returns, so the
  ground map thins out over gas too. A ship or chaff `BeamHit` carries the
  **one-way** figure (`gasTransmission`), since `returnSignal` does the
  doubling; only the ground map, which has no energy budget, takes the round
  trip.

Chaff is not on this list any more: a decoy cloud is *volume clutter*
(`Radar.reflectorsAlong`, `Radar.chaffCells`). A ray crossing a cloud brings
back one echo per range cell (`RADAR_PULSE_LENGTH_PX` deep), each priced by
`signalPath.chaffCellCrossSection(range, depth)`: the cell's cross-range side
is R·θ, so the slice of cloud in one cell — and its echo — grows linearly with
range, while a hull is a point target and does not. The ray also carries on
through the cloud (`decoySettings.ONE_WAY_TRANSMISSION`, paid twice), so a
hull behind or inside it still answers. Nothing decides between the two by
occlusion; they compete on energy. In STT that contest is local: the range
gate (`STT_RANGE_GATE_PX`) keeps only echoes near the expected range, and
`TrackingComputer`'s `energyGate` fuses whatever is inside the track gate into
one measurement at its energy centroid — a split gate balancing its halves.
Far out (beyond `BURN_THROUGH_REF_PX`-scaled burn-through) the cloud
dominates and the lock walks onto it as the hull flies clear; close in the
hull dominates and the lock holds. Every cloud a ray crosses is also logged
as clutter (`CLUTTER_CHAFF_DENSITY`), which switches the Doppler filter in
around it (below).

### `modules/trackingComputer.ts` — `TrackingComputer`
The heart of the simulation. It builds **tracks purely from geometry** — there
are no entity IDs in the return data. Per call (one RWS sweep, or every STT
frame):

1. **Clustering** — chain single-linkage (BFS frontier): a return joins a
   cluster if it falls in the *same resolution cell* as any member
   (`sameResolutionCell()` in `data/signalPath.ts` — inclusive on both axes:
   adjacent bins are the receiver's own reporting grid, not distinct
   targets, so detected cells that touch form one plot, the way a real
   set's plot extractor groups them; `|Δrange| <= RADAR_PULSE_LENGTH_PX` and
   `|Δbearing| <= RADAR_BEAM_WIDTH_DEG`, the same two constants the ground
   map is quoted against, not an isotropic px radius).
   This keeps a wide ship body as one contact instead of splitting it, and it
   is why two ships in close formation read as one fat contact at long range
   and split into two as they close — cross-range resolution is a fixed
   angle, so the px gap it takes to tell them apart grows with range.
2. **Amplitude-weighted centroid** — the cluster's position, range and
   bearing are averaged weighted by each return's effective signal
   (`RadarReturn.signal`): looks nearer the beam boresight came back with
   more of the beam pattern (`beamPattern()` in `data/signalPath.ts`) and
   steer the contact; a grazing hull-edge look came back faint and barely
   moves it. This is the bearing estimate a monopulse comparator forms, and
   it replaces the old discrete α-trim — the trim falls out of the
   amplitudes instead of being a flat geometric rule.
3. **Association** — one-to-one global nearest neighbour (`associate()`):
   every (centroid, track) pair inside `TRACK_GATE_RADIUS_PX` of the track's
   **velocity-predicted** position, shortest first; each track takes at most
   one plot per update and each plot feeds at most one track. A plot whose
   nearest track is already taken starts a track of its own. So the gate
   only decides *which* track a plot belongs to — whether two hulls are one
   contact or two is settled by step 1's resolution cell alone. (Before, every
   plot inside a gate fed that track, and the 200 px gate merged pairs the
   receiver had resolved, e.g. a flight 80 px abreast.)
4. **α-β filter** — the matched track's position and velocity are smoothed:
   ```
   innovation = measurement − predicted
   pos += ALPHA * innovation
   vel += BETA  * innovation
   ```
   This is the *temporal* noise filter. `ALPHA` trades smoothness against lag.
5. **Aging & cap** — unmatched tracks lose confidence and are dropped after
   `MAX_MISSED_SCANS`. In TWS the track list is capped to the
   `maxTracks` highest-confidence tracks.

> **Units caveat:** `track.speed`/`velX`/`velY` are measured in **pixels per
> scan**, not physics pixels-per-step. Missile guidance must not feed
> `track.speed` into a lead-intercept solver directly (see MissileGuidance).

`createFakeHits()` is the jamming variant of `processHits()`: it displaces every
buffered hit by a *single shared* bearing/range offset before running the same
detection test. The shared offset keeps the spoofed returns clustered, so the
tracking computer forms one coherent **false track** that replaces the real
contact (the genuine returns are discarded). See `Jammer` below.

### `modules/jammer.ts` — `Jammer`
Active radar deception. Owned by every ship's radar (like `RwrReceiver`), though
only the player triggers it (key **J**). A burst runs for `JAMMER_DURATION_MS`,
then sits on cooldown until `JAMMER_COOLDOWN_MS` have elapsed *from activation*.
While active it projects a `JAMMER_CONE_DEG` cone ahead of the ship.

The victim radar drives the effect, not the jammer: each frame `Radar.detectJamming()`
checks every contact and a jammer "takes" if **(a)** the victim's beam actually
paints the jamming ship and **(b)** the victim sits inside that jammer's cone
(`Jammer.covers()`). Geometry only decides who is *in* the contest; the
outcome is decided by energy (see the realism roadmap's jamming item):

- **RWS/TWS** — the burst must first beat the sweep's own echo at the J/S
  contest (`jammerSignal` vs `Receiver.dwellSignal`, the strongest
  integration group of the real hits). A winning burst routes the sweep
  through `Receiver.createFakeHits()` with the jammer's error, producing a
  ghost track offset from (and replacing) the real one; the error is rolled
  once per activation, so the ghost is stable. A burst that loses — burn-
  through: the echo grows as the fourth power of closing range while the
  burst only strengthens as the square — leaves the real returns untouched.
- **STT** — the concentrated beam is *not* spoofed; the burst is noise in it.
  The beam gathers the jammer's energy as well as the echo's, so its gain
  counts once for the burst and twice for the echo. The burst raises the noise
  floor to `1 + JAMMER_MASKING_FACTOR × J` and the frame's return is swallowed
  when the echo fails the ordinary detection curve against it
  (`jammedDetectionProbability`). Starved frames feed the missed-frame
  lock-break counter: against a nose-on fighter a burst breaks locks held
  beyond roughly 400 px, and the lock burns through inside roughly 300 px.
- **Either way, the victim hears it** (`registerJammingStrobes`) — a burst is
  a loud one-way emission, and the victim's RWR marks the jammer as a strobe
  at its bearing (`RwrContact.isJammer`, yellow filled diamond), replacing
  that ship's plain search symbol while it transmits.

All tunables live in `radar/data/radarGameSettings.ts`.

### `modules/terrainMapper.ts` — `TerrainMapper` (+ `renderer/terrainRenderer.ts`)
The ground-mapping half of the radar. Terrain — asteroids and fixed structures
(the surface, the launchpad, the dish station's rock and tower; `Terrain` in
`radar/data/types.ts`) — is **not** trackable: it is passed to `Radar.update`
as a separate `terrain` list, one list for the whole scene that every radar,
the dish station's own included, is occluded by. Each piece is one Matter body
shaped to its sprite (`entities/spriteOutlines.ts`, traced with
`tools/traceOutline.js`), and the raycaster reads that body — so a rock's
dents shadow and echo as drawn. A body the antenna stands inside is skipped
(the ship parked on the pad, the dish inside its own tower); otherwise terrain
and ship returns compete for the beam — the nearer return wins — so terrain
masks ships behind it (and a near ship masks the terrain behind it), but a
terrain hit never enters the receiver/tracking pipeline. Instead the raw hit
point goes to the `TerrainMapper`, which keeps a short phosphor-decay buffer
(`TERRAIN_SAMPLE_TTL_MS`) and hands it to the `TerrainRenderer`: soft stacked
green blobs that blur into a coherent shape as the sweep paints neighbouring
returns, plus a dark radar shadow cast from each return away from the antenna
out to max range. Player-only, like the `RadarRenderer` — AI radars discard
terrain returns (but their beams are still blocked by terrain).

### `modules/cfarDetector.ts` — `CfarDetector`
Ground/volume clutter and the adaptive (CFAR) threshold it forces on ship
detection, scoped to the search picture (RWS/TWS) — STT does not use it. Every terrain hit the
ground map paints and every sample along a gas volume's spine also logs a
clutter return into a world-space grid (`CLUTTER_CELL_PX`, deliberately not
the ship-return resolution cell — clutter belongs to a place, not to the
antenna's momentary view of it). `noiseFloorMultiplier(point)` is real
cell-averaging CFAR: the mean density across a `CFAR_REFERENCE_CELLS` window
around a point, excluding the cell under test itself (the guard cell, so a
return cannot inflate its own threshold). `Receiver.processHits` divides a
hit's signal by that multiplier before the usual Pfa test — a target sitting
against a rock or inside a cloud has to clear a floor raised right there, not
the flat one everywhere else, which is what makes clutter *mask* a contact
rather than merely dim it uniformly.

On top of that threshold the tracking computer runs the MTI gate (see the
realism roadmap's radial-velocity item, §9): `clutterDensity(point)` answers
"is there significant clutter here at all", and a contact whose fitted radial
rate is below the blind speed inside it is rejected as clutter itself — a
parked hull in clutter never holds a stable track, while the same hull under
way lifts out.

The Doppler half acts earlier, per echo. Every `BeamHit` carries
`radialSpeed` — the reflector's own Matter velocity projected on the line of
sight (`signalPath.radialSpeed`), zero for terrain and chaff — and
`CfarDetector.notchGain(point, radialSpeed)` is the fraction of its energy the
clutter filter passes: 1 where the clutter map — the echo's own cell or the
CFAR window around it — is below `MTI_ACTIVATION_DENSITY` (a
clutter-map-controlled MTI only filters where it has to; unlike the CFAR
threshold it may read the cell under test, since only clutter is ever logged
there, never a hull), else the Gaussian notch `dopplerNotchGain` (`DOPPLER_NOTCH_WIDTH`,
floor `DOPPLER_NOTCH_FLOOR`, i.e. 30 dB). `Receiver.processHits` multiplies it
into each hit's signal before integration. So a hull beaming the radar among
rocks, gas or chaff sinks with the clutter, the same hull in clear space does
not, and the range law still buys burn-through. Search modes only (RWS, TWS,
dome); STT does not filter. The VIM-220 seeker (`missileRadar.ts`) runs the
same notch, switched in when a cloud or a rock's bounds lie within
`SEEKER_CLUTTER_REACH_PX` of its target.

The thermal false alarm (`rollFalseAlarm`) takes a `rateFactor`:
`Radar.setFalseAlarmFactor(f)` scales `RADAR_FALSE_ALARM_RATE` by `f` (a scene
whose lesson is the false alarm turns it up). Factor 1 multiplies by exactly 1,
so the standard detector's draws and outcomes are unchanged.

### `modules/rwr.ts` — `RwrReceiver`
Radar Warning Receiver. A passive receiver: when another ship's emission hits
this ship it records an `RwrContact` (bearing, locked?, jammer?, timestamp).
Contacts age out after `CONTACT_TTL_MS`. The HUD reads these for the threat display.

Each emission arrives with an `EmitterSignature` — what its pulse train
measures as — and the RWR's own threat library maps it to a missile
designation (`RwrContact.missile`): `vim220-seeker` (a VIM-220's active
seeker, heard at the missile) is **22**; `vim177-illuminator` (an STT lock
while its owner has a VIM-177 in flight, `FireControl.isGuidingSarh()`) is
**7**, heard at the shooter, since a semi-active missile emits nothing of its
own. A plain `ship-radar` is not a missile. The HUD draws a missile as a red
triangle with its number in vector 7-segment strokes — not Phaser text, since
every Text object draws 31 `Math.random` values and would shift the seeded
test dice.

A contact does not require standing in the exact instantaneous beam:
`Radar.illuminateRwr()` also tests ships off to the side at
`ANTENNA_SIDELOBE_LEVEL` times the beam's gain — real antennas leak in every
direction, just far more weakly — always as a plain (green) search contact,
never a lock, and tested once per sweep leg. The leak is weak, so it only
clears the receiver's floor close in. STT skips this test entirely: staring has
no natural once-per-leg cadence to gate it on.

### `modules/flightDatalink.ts` — `FlightDatalink` (PPLI)
The intra-flight net of a two-ship `Flight`. Each member's terminal publishes its
PPLI (Precise Participant Location and Identification: id, position, velocity)
every frame from `Radar.update()`, independent of the radar mode — the link is
not a radar emission, so a wingman in EMCON is still on it. This is the only
thing that can say whose side a contact is on, and it is used two ways:

- **Tracks.** After each update the radar tags a track `friendly` when it lies
  within `PPLI_CORRELATION_PX` of a wingman's PPLI, widened by the distance the
  wingman covers in `PPLI_SCAN_LAG_MS` (the track is a sweep or two old, the PPLI
  is current). The track stays in the tracking computer — a real echo that
  still shadows what is behind it — but `displayedTracks()` (everything fire
  control, STT entry and missile guidance see) and `getHostileTracks()` (what
  the AI chooses contacts from) leave it out.
- **RWR.** `RwrReceiver.receive()` marks an emitter `friendly` when its bearing
  is within `RWR_BEARING_ACCURACY_DEG` of a wingman's bearing (an RWR knows
  bearing only). Friendly contacts are hidden from `getRwrSignals`,
  `getPlatformContact`, `getPrimaryRwrContact` and `getRwrSources`, so a
  wingman's search never triggers HUNT or EVADE. Locks and missile seekers
  (`missile-N` keys) are never friendly: see the note under "Shared picture".

Both correlations are deliberately generous and so deliberately blind in one
place: a hostile inside the track gate of the wingman, or exactly behind its
RWR bearing, is masked as well. A radar with no datalink is unaffected: in every
scene but Escort that is the player's (see below).

#### The player's escort (J.2)
The player used to have no datalink - a deliberate gap: no friend on the scope
for PPLI to tag, so nothing for it to do. The Escort scene closes it. `scene.add.escort({ player })`
(`flightFactory.ts`) places a friendly, scripted wing on the player's station and
puts both radars on one `FlightDatalink`: `Flight<PlayerShip>` with
`humanLead: true`. Nothing else changes in the radar - the same
`setDatalink()`, `updateFriendTags()` and `RwrReceiver` friend filter that serve the
AI flights now serve the player, with the same `PPLI_CORRELATION_PX` gate widened by
the sweep lag. A scene that never asks leaves the player's `datalink` null and
behaves exactly as before.

What the player gets: the wing's track is tagged `friendly`, so it is on the scope
list (a real echo, it still shadows what is behind it) but not in
`displayedTracks()` - the scope marks it with a hollow blue circle instead of a contact, STT will not lock it, a missile
is never guided onto it; the wing's search radar is no RWR warning; and the
player's tracks go out on the link, so the wing is cued by what the player sees.
The player's trigger is *not* otherwise gated: the player has no autonomous IFF
(`iffAutonomous` false), so a track that merely answered an interrogation stays
shootable - that call is the pilot's. The two identifications are deliberately
different tools: PPLI is *positional* and automatic but only knows the wing, so a
hostile that closes inside the wing's gate reads friendly (and is marked as
one) - the same blindness the AI flights have; IFF is *by transponder* and
needs the I key, which is how the Mule crossing your nose is told from a bogey.
The wing's own radar tags the player's track the same way (the player's PPLI is
on the net), so its missiles and its seeker's friend picture keep off the player.

`humanLead` changes three things in `Flight`, all because a person leads by
intent, not by plan: `chooseTactic()` is always `formation` (no bracket or
shooter/cover can order the player about, and the wing is never told to wait for
the lead's plan); the sort gives the wing a single group on the link instead of
holding it back; and `closing()` keeps the wing on its station rather than running
at the group, so it shoots from beside the player (its own track, or the player's
on the link) and the player decides how near the fight goes.

#### Shared picture, sort and launch on remote
The same link carries each member's *hostile* surveillance tracks
(`publishTracks()`, every frame from `Radar.update()`, after the friend tags).
Only tracks matured to `LINK_TRACK_MIN_AGE_SCANS` go out (a one-scan track is as
likely a false alarm as a ship); the report is a snapshot (position, velocity,
age, confidence) stamped with the sender, and the radar's own numbering is
meaningless off its own ship. A radar in EMCON holds no tracks and so sends none.
A report older than `LINK_TRACK_STALE_MS` is not trusted: a member that is
destroyed, goes silent or loses the track drops out of the picture within a few
frames.

`FlightDatalink.groups()` fuses every member's reports into one picture: two
reports within `LINK_TRACK_CORRELATION_PX` (the tracking computer's own 200 px
association gate, which also exceeds two radars' jitter and one sweep of
target motion) are the same target, and a pair the tracker would have merged is
one group to the flight too. The ordering is fixed (source, then track number),
so every member asking gets the same answer.

`Flight.assignmentFor()` is the **sort**: groups ordered by azimuth, the lead
taking the left-most and the wing the right-most; with one group the lead takes
it and the wing has nothing to sort. Azimuth is measured off the lead→picture
axis, not the lead's nose, so a crank or skate turn does not swap left and
right mid-shot. The AI uses it to confine each member to its own group
(`contactSorted` confines a TWS shot to the track on it).

**Launch on remote.** A wing with a sorted group but no track of its own on it
may hold EMCON, close on the lead's report and fire a VIM-220 at it:
`Radar.shootOnRemote(track)` → `FireControl.shootOnRemote()`. The missile needs
no illumination from its shooter (ARH), so the shooter's transmitter can stay
off — nothing on the target's RWR ever heard the wing. The ring still binds,
and it is the shooter's: the report must be inside `RADAR_DEFAULT_RANGE_PX` of
the *wing* (`Radar.remoteTracksInRing()`), fresh, and a round on the rail; the
track is re-resolved against the link, so an old or invented one launches
nothing. Mid-course the missile (`targetViaLink`) is guided from the same
ring-gated remote list (`GuidanceContext.remoteTracks`) instead of the launching
radar's tracks; when the lead loses the track the missile flies to the last
position the link gave it, where its own seeker comes up (see Tactics below). `displayedTracks()` is untouched: ordinary TWS
and STT firing still see only the ship's own picture. No VIM-177 remote option:
SARH rides the shooter's own illumination.

**Tactics** (decision_tree.md, "Flights") ride on all of this. `Flight.chooseTactic()`
reads only the held shared picture and the members' stores: *shooter/cover* has the
lead radiate and hold the track while the silent wing launches on remote (the
target's RWR hears one emitter); *bracket* splits the pair 60 degrees either side
of the axis so the target sees them more than the RWS half-azimuth apart;
*grinder* alternates the shot between them. Radar-side consequences: the group a
wing is cued onto comes from the link only; a *lead* may be pointed by the wing's
link track (a cue to radiate and look - the lead still needs its own track to
shoot); a remote-launched missile whose mate's track number changes (the lead's
tracker re-formed, as after an STT lock is dropped) re-associates once with the
link track nearest the target's last position, and flies to that position if none
is near; and a missile carries the flight's PPLI so its seeker keeps off the flight
mates (below), while the shooters check the line before they fire.

**Seeker PPLI.** The flight mate's hull is in the seeker's world like any other
(`Radar.update()` no longer hides it): it reflects, it can be hit. What keeps a
missile that missed from choosing it is a friend picture the missile carries.
While its launcher lives, `MissileGuidance` hands a live VIM-220's seeker the
launcher's view of the net each frame - the other members' PPLI
(`MissileRadar.setFriendPicture`, the datalink uplink; `GuidanceContext.datalink`).
A return the seeker would lock or re-acquire that correlates with one of those
PPLI is skipped, by geometry only, with the same rule the ship radars use
(`correlatesWithPpli`: `PPLI_CORRELATION_PX` plus the member's sweep of travel).
The copy is only as good as the link: nothing but the launcher refreshes it, and
it is trusted for `PPLI_STALE_MS` - a shooter that dies leaves its missiles with a
picture that ages out in half a second, after which the seeker will lock a flight
mate like anything else. Not protected: a wingman within the gate of the real
target (masked together), and a missile that physically arrives at a mate.

**Shooter deconfliction.** A seeker that refuses a friend is the last line, not the
licence. Before any member fires (own track or on remote, `AiUnitController.
tryShoot`/`isReadyToEngage` ask `Flight.clearToFire`) it checks the target against
the other member's PPLI and holds fire when the mate is inside the target's
correlation gate, or inside the cone a VIM-220 coming off the shooter's line would
search (from `ACTIVE_RADAR_ACTIVATION_RANGE` short of the target, `ACTIVE_RADAR_AZIMUTH`
either side, out to `ACTIVE_RADAR_RANGE`). The bracket's split and the cover's
station keep the mate out of that cone in the ordinary course; if one drifts in,
the shot waits. A round that nonetheless meets a mate is friendly fire - realistic,
and not guarded against.


### `modules/iffInterrogator.ts` — `IffInterrogator` (IFF)
Radar cannot tell friend from enemy: a track is geometry. The interrogator rides
on the radar antenna and *asks*. The **transponder** is not in this module - it is
the host ship's (`Ship.iffCode`, from `Ship.side`: the player's side is code 0,
the enemy's 1).

- **Interrogation.** One beam is steered at each track (at least
  `IFF_BEAM_WIDTH_DEG`, wider close in so it covers the whole reply gate). A
  transponder inside any beam hears the question if the one-way signal
  (`emissionSignal`, range squared, gas on the path priced in) clears
  `IFF_DECODE_SIGNAL`. It answers only if its code equals the interrogator's.
- **Reply.** The second leg is one-way as well. Both legs at power 1 reach about
  1.7x the rated range, so IFF works well past the scope's ring (and past the
  range a hull's echo is any use) and fails beyond the one-way horizon or behind
  thick gas. A coded reply is decoded, not detected against noise, so a leg is
  heard or not: no Pd roll. The reply's range and bearing are jittered by
  `measurementJitterPx` of its own signal.
- **Correlation.** A reply is attached to a track by a range / cross-range gate
  (`IFF_GATE_RANGE_PX`, `IFF_GATE_CROSS_RANGE_PX`), never by entity id; a real
  interrogator does not know which hull it spoke to. A track with a reply in its
  gate reads `friendly`; every other track asked reads `unknown` (no reply: not a
  declaration of hostility - an out-of-range or gassed friend reads the same).
  **The trap, kept on purpose:** a friend and a foe inside one gate are one track
  and one answer, so the foe reads friendly. Tested.
- **State and ageing.** `Track.iff` = `{state, at}`; absent is `not interrogated`
  (`iffStateOf()` in `data/track.ts`). A result stands `IFF_STATE_VALID_MS`, then
  the track reverts: it can split, swap hulls or lose a transponder unseen.
- **Who asks.** The player on the **I** key (`Radar.interrogate()`, cooldown
  `IFF_COOLDOWN_MS`, needs at least one track and a radiating radar; the scope's
  range readout shows `IFF [I]` while that holds). Tracks are marked on the scope:
  blue box and ring = friendly reply, amber frame = no reply. An AI radar is
  *autonomous* (`setIffAutonomous`): it interrogates matured tracks the moment
  they mature, re-asks every `IFF_AUTO_INTERVAL_MS`, never fires on a
  friendly-reply track. (Known gap: a track younger than `IFF_AUTO_MIN_AGE_SCANS`
  has not been asked yet, so a very young blip can still be shot at.) A lock that turns out friendly is dropped. The player's
  trigger is *not* gated: a friendly reply is information, the shot is the
  pilot's call.
- **Availability.** `Game.iffAvailable()` (default true) is restated to every
  radar each frame; `CampaignLevel` returns false, so the story levels (level 1
  is visual identification) are unchanged.
- Known simplifications: terrain does not block the exchange (only gas does), and
  an interrogation is not heard by anyone's RWR.

### `modules/missileGuidance.ts` — `MissileGuidance`
The seeker/autopilot for missiles in flight. Advances each missile on the simulation clock and
steers each one per its type. A live VIM-220's seeker is also handed the launcher's
PPLI picture of its flight each frame (see *Seeker PPLI* above). Guidance phases:

- **Boost (age < 2):** hold the launch heading (flies straight off the rail).
- **VIM-177 (SARH):** rides the ship's STT illumination, and has no other
  guidance source — it is steered from the STT *track*, never from the target
  entity. An STT track is refreshed every frame, so its smoothed velocity is in
  the same per-frame units as the missile's speed and the intercept can be led;
  pursuit is the fallback. Lose the lock and the missile flies ballistic.
- **VIM-220 (ARH):**
  1. **Waypoint route** (if the player set one) — fly to WP1, then steer along
     the WP1→WP2 leg.
  2. **Mid-course** — pure pursuit toward its assigned TWS track position
     (pursuit, not lead, because track speed is in scan units). When the updates
     stop (launcher in EMCON, track dropped, launcher lost) it flies to the last
     position it was given (`ActiveRadarMissile.aimPos`), as a round on its
     inertial platform does; that position is where the target *was*, so the
     longer the silence, the worse the aim.
  3. **Terminal** — once within `ACTIVE_RADAR_ACTIVATION_RANGE` of the assigned
      track, or of that last position (or past WP1 on a route), the onboard
      seeker activates, searches its forward cone and locks the nearest
      *detectable* contact. The seeker runs the same energy budget as the ship
      radar (see `data/signalPath.ts`): a candidate must return at least the
      noise floor (`MISSILE_SEEKER_MIN_SIGNAL`) — out and back at the fourth
      power of range, scaled by the hull's presented cross-section weighted by
      the specular glint of the facet struck, taxed by gas, and shadowed by
      terrain standing between the seeker and the hull (same occlusion rules as
      the ship radar's beam). Unlike the ship radar there is no probabilistic
      fade-in at the edge: the seeker re-tests every frame, and a per-frame roll
      of a never-zero `Pfa` would eventually lock anything, so a
      continuously-dwelling set is modelled as the hard SNR gate it is. The
      seeker's rated range is quoted at its own beam width — no `beamGain`
      term. From then on it holds track by *geometry*, not identity: it points
      its gimbal where it estimates the target to be and re-detects whatever is
      inside `MISSILE_SEEKER_BEAM_DEG` that frame — so a target that out-turns
      the gimbal falls out of the beam, and another ship that wanders into it
      gets locked instead.

`interceptVector()` solves the quadratic time-of-flight; `pursue()` is the
fallback that simply points at the target's current position.

### Infrared: `data/infraredPath.ts`, `modules/irst.ts`, `modules/irSeeker.ts`
The passive side of the sensor suite. Nothing is transmitted, so nothing is
ever warned: no RWR contact for the IRST, its lock, or a VIM-90 in flight.

- **Signature** (`Ship.irIntensityToward()` → `irSignature()`): a warm hull
  (`IR_HULL_INTENSITY`) from every aspect, plus the engines
  (`IR_PLUME_INTENSITY`) scaled by throttle × share of engines lit, and by
  aspect — `IR_PLUME_FRONT_VISIBILITY` of it from dead ahead, all of it from
  dead astern. Reference (= 1) is full throttle tail-on.
- **Budget** (`irSignal()`): one-way, falling with range² (a point source's
  irradiance), against a sensor's rated range; `irTransmission()` is the same
  Beer-Lambert `gasTransmission()` the radar pays, at
  `IR_GAS_ATTENUATION_PER_PX` (~4x the radar's), so gas blinds IR long before
  it blinds the radar. Terrain blocks the line of sight (`Ray.isOccluded()`,
  shared with the VIM-220 seeker). Hard threshold, no Pd roll: thermal
  emission is incoherent and does not scintillate like a radar echo.
- **IRST** (`Irst`, fitted to the player's ship by the factory, owned by
  `Radar` like the RWR). Its own radar mode, `'irst'` (`Radar.enterIrst()`):
  the transmitter is as silent as in EMCON (`Radar.isTransmitting()`), and the
  head runs only in that mode — leaving it calls `Irst.reset()`, so contacts
  and lock go with it. It scans the narrow `IRST_FIELD_OF_REGARD_DEG` window
  off the nose every `IRST_SCAN_FRAMES` ticks into
  **bearing-only** contacts (no range — drawn as amber lines), merged within
  `IRST_RESOLUTION_DEG`, associated one-to-one by bearing. `lock()` (E, the lock key, in IRST mode)
  takes the contact nearest the nose and tracks it every tick in a
  `IRST_TRACK_FOV_DEG` window with an α-β on bearing; it breaks after
  `IRST_LOCK_BREAK_FRAMES` without the source or at the field-of-regard edge.
- **VIM-90** (`InfraredMissile` + `IrSeeker`): lock-on before launch.
  `FireControl.fireVim90()` uncages the seeker on the cue — the radar's STT
  line of sight if locked, else the IRST lock — and releases only with tone
  (a source above `IR_SEEKER_MIN_SIGNAL` in `IR_SEEKER_FOV_DEG`, within
  `IR_SEEKER_GIMBAL_DEG` of the nose). In flight the seeker follows the
  strongest heat in its window by geometry; `MissileGuidance.guideInfrared()`
  flies proportional navigation (`IR_PN_NAVIGATION_CONSTANT` × line-of-sight
  rate, capped by the airframe's turn limit) — the guidance law that needs
  only an angle. The STT cue is bound by the ring like every radar weapon
  input; the IRST cue has no range at all, and the seeker's own threshold is
  what limits the shot.
- Known simplifications: missiles and chaff carry no heat (only ships are IR
  sources); AI ships have no IRST and never fire the VIM-90.

### Engineering mode: `data/engineeringLog.ts`, `renderer/engineeringConsole.ts`
The explanatory layer: every budget the signal path already computes, printed
as a line, so a player can read *why* the scope shows what it shows. It
narrates; it never decides.

**Where the lines come from.** `Radar` formats them and sends them through
`eventEmitter.emitEngineering({ at, source, text })` (`radarEventEmitter.ts`),
always behind `hasListener('engineering')` — the signal path runs per ray, and
an AI radar has an emitter nobody hears, so it formats no string and adds no
work. Sources: `receiver` (`Receiver.processHits` hands each integration
group's verdict to an optional reporter, a `HitDecision`: echo × Doppler notch
× scintillation ÷ CFAR floor = judged figure, Pd, detected or rejected, and
whether clutter did it; plus thermal false alarms), `tracker`
(`TrackingComputer.setObserver`: track started, first missed dwell, echo
believed again, echo rejected by the MTI gate with its radial rate against the
notch, dropped, evicted by the TWS cap, STT gate fusion — each on a *change*,
not every dwell), `antenna` (`Antenna.isServoSaturated()` / `trackLagDeg()`:
"bearing rate 28°/s > servo 20°/s", and every STT lock break with its cause),
`jammer` (the J/S contest of a sweep or an STT frame, own burst start). A
staring (STT) radar decides sixty times a second, so its repeated verdicts are
throttled to one line per `ENGINEERING_STT_REPEAT_MS` unless they change.
Nothing here draws a random number or alters a detection outcome: the reporter
only reads what the decision used (a test runs the receiver with and without
one on a fixed stream and compares returns and draws).

**The log (I.2).** `EngineeringLog` subscribes to `'engineering'` and keeps the
last `ENGINEERING_LOG_WINDOW_MS` (60 s) of events, never more than
`ENGINEERING_LOG_MAX_EVENTS`. The player's radar owns one from the moment its
renderer is attached; any other radar gets one only when something asks
(`radar.getEngineeringLog()`), which is also what starts it narrating. API for
the verdict panel: `radar.getEngineeringLog().eventsSince(now - 60000)` (oldest
first, `{ at, source, text }`), `recent(n)`, `size()`, `revision()`.

**The contact page (I.3).** With the scan log switched on (the player's radar:
`TrackingComputer.setScanLog`), each track carries `scanLog?: TrackScanEntry[]`,
at most `TRACK_SCAN_LOG_LENGTH` dwells: scan index, scene time, outcome
(`born`, `hit`, `clutter`, `coast`), the plot's signal, the confidence after
that dwell and a note (the MTI numbers). An AI track has no `scanLog`.

**The console.** `new EngineeringConsole(scene, radar)`: toggled with **G**,
off by default. While off it has no Text object, no listener on the radar and
returns from `update()` at once; the first switch-on creates its one Text, pins
it to the top-right corner (zoom-corrected like the RWR widget, and scaled by
1/zoom so the glyphs keep their size) and shows the last
`ENGINEERING_CONSOLE_LINES` log lines plus the page of the designated (else the
locked) contact. It drives itself from the scene's post-update and removes
itself, its key and its Text at shutdown; `update()` / `destroy()` are public.

### `renderer/radarRenderer.ts` — `RadarRenderer`
Draws the cone, sweep/lock beam, contact boxes, the loadout/range/TTA readout
on the right cone edge, the jammer status readout on the left cone edge, the
jamming cone wedge, and VIM-220 waypoints. **Player-only** — created in the ship
factory and injected via `radar.setRadarRenderer()`. Draws directly to the
scene's shared `Graphics` object, which `main.ts` clears each frame.

### `renderer/interfaceRenderer.ts` — `InterfaceRenderer`
The HUD around the player ship: mode buttons (RWS/TWS/STT/SHOOT), speed
buttons (1/3, 2/3, FULL and REV — slow astern, the landing setting), zoom,
radar-warning text, and the RWR threat diamonds.

---

## Modes

| Mode | Azimuth | Tracks | Beam behaviour | Weapon |
|------|---------|--------|----------------|--------|
| **RWS** (Range While Search) | 60° | unlimited | sweeps | — |
| **TWS** (Track While Scan) | 45° | up to 3 | sweeps | VIM-220 |
| **STT** (Single Target Track) | 60° gimbal limit | 1 (locked) | stares at the track | VIM-177 |

- **RWS ↔ TWS** switch freely and keep their tracks.
- **STT** can be entered from RWS or TWS; it locks the highest-confidence
  track and concentrates the beam on it. Leaving STT re-acquires from scratch.
- STT is a closed loop, and nothing in it reads a target's true position: the
  tracking computer's predicted position commands the antenna, the antenna slews
  toward that command at a finite rate, the beam illuminates whatever is really
  inside it, and those returns correct the prediction.
- A lock is designated off an RWS track that may be a whole sweep old, so the
  beam opens to `STT_ACQUISITION_BEAM_DEG` for a short dwell before collapsing
  to the `STT_BEAM_DEG` tracking beam.
- The lock breaks if the commanded bearing leaves the ±30° gimbal limit, or
  after a sustained loss of return — which a target can cause by masking behind
  terrain, chaff or jamming, *or* by driving its bearing rate past what the
  antenna servo can follow.

---

## Weapons

| Missile | Guidance | Requires | Notes |
|---------|----------|----------|-------|
| **VIM-177** | Semi-Active Radar Homing (SARH) | STT lock | Needs continuous ship illumination; ship must keep the lock. |
| **VIM-220** | Active Radar Homing (ARH) | TWS track | Ship guides it mid-course; its own radar takes over at terminal. Supports mid-course waypoints. |
| **VIM-90** | Infrared | Seeker acquisition | Uses proportional navigation after boost. |

Set top speed, turn rate, thrust budget and flight limit in
`src/entities/entitySettings.ts`. Live guidance, the HUD and AI share
`src/radar/data/missileMotor.ts`. The two-second boost starts at 60% speed.
Coasting costs no fuel. After boost the motor recovers up to 12% of top
speed per second. Turn load is the fraction of maximum turn rate raised
to 1.3. At full load steering costs 0.75 fuel seconds per second in addition
to thrust. Turn drag is proportional to current speed, with a coefficient of
0.4 per second at full load. Both costs scale with load. A one-second
full-rate turn from top speed leaves a powered round at about 77% speed.
After depletion only the turn loss applies. Flight ends at the lifetime cap
or 30% speed. See the [balance sweep](#missile-balance-sweep) below.

`modules/launchEnvelope.ts` integrates the same motor in 125 ms steps.
The HUD searches for the outer launch limits. AI checks only the actual
shot at trigger time and rechecks at most four times per second. The
source radar's sweep duration travels with datalink reports so a silent
wing can interpret the source track's speed.

### Missile balance sweep

Run `pnpm balance:missiles` and `pnpm balance:missiles --validation` at
the repository root. The [runner](../tools/missileBalance.js) uses the game
motor and a separate 60 Hz trajectory loop. Each grid covers three weapons,
eight ranges as fractions of straight travel, four initial target headings,
four launch offsets and four scripted paths. The validation grid uses
different ranges, diagonal target headings and opposite launch offsets.

Targets fly at 6 px/s. They hold course, turn directly away, reverse between
25° offsets, or turn away and make a late 75° break. The late turn starts
three seconds before the nominal straight travel time. These scripted paths
isolate the energy model from pilot reactions. Each run assumes perfect
measurements and continuous support. It counts a pass within one pixel of
the target centre as an intercept. Terrain, seeker acquisition, hull size,
countermeasures and the proximity fuze are outside this comparison.

| Scenario | Shots | Previous intercepts | Tuned intercepts |
| --- | ---: | ---: | ---: |
| Main grid | 1,536 | 976 | 953 |
| Validation grid | 1,536 | 1,047 | 1,020 |
| Main grid at 35%, 55% and 70% range | 576 | 576 | 576 |
| Main grid at 30° launch offset | 384 | 236 | 215 |
| Reversals across both grids | 768 | 458 | 439 |
| Immediate escape across both grids | 768 | 452 | 440 |

The last four rows are subsets of the first two. The previous motor used
quadratic steering, a 0.5 steering surcharge, 28% fixed turn loss and 20%
recovery. With reversals, 254 of 768 tuned shots emptied the tank, up from
three. A dry round can still hit. Immediate escape and weaving yielded very
similar intercept counts. The grids deliberately sample the edge of the
envelope heavily, so these counts do not estimate campaign hit rates.

The runner also checks the game's 125 ms steady-course estimate against
the 60 Hz results. All 768 matched in this pass. Separately, a Phaser
check fired both radar weapons at broadside cargo hulls at 300 and 480 px,
at 0° and 15° offsets, stationary or weaving away. The tuned rounds hit
all eight stationary targets and six of eight weaving targets. Both misses
were VIM-177 shots at 480 px. This small sample exercises actual sensors
and collisions. It does not establish a general survival probability.

---

## Extending

- New mode → add to the `Mode` union, give `Antenna.getAzimuth` a case, and
  branch in `Radar.update`.
- New missile → add an entity class, a guidance branch in
  `MissileGuidance.update`, and a fire path in `FireControl.shoot`.
- Tracking behaviour is tuned by `GATE_RADIUS`, `ALPHA`,
  `BETA`, `MAX_MISSED_SCANS` in `trackingComputer.ts`, and by
  `RADAR_BEAM_WIDTH_DEG`/`RADAR_PULSE_LENGTH_PX` (the resolution cell
  `cluster()` groups returns by — shared with the ground map) in
  `radarGameSettings.ts`.
- Jammer behaviour (duration, cooldown, cone width, error magnitude, masking of a
  lock) is tuned by the `JAMMER_*` constants in `radar/data/radarGameSettings.ts`.

## Reading the enemy's net, and gas that moves

In Level 3 the dish listens to the raiders' datalink and shows what their net says
about its participants as orange corners. A position report is a claim: a transmitter
can say anything. An echo is energy that came back off something. So corners with no
cyan diamond and no return of your own under them are a ghost - the same test a real
picture is put to when a datalink and a radar disagree.

The gas band can drift (Levels 2 and 3). It is the same absorbing capsule, only
elsewhere each frame, so the energy budget, the clutter log and the AI's cover all
follow it, and the pickets keep their station on it.
