Decision Tree

DEF patrolRoute => A patrol route is flying a horizontal or vertical line for 500 units, then turn left or right for 150 units and turn in the same direction as last turn. Then fly the same length back again and turn two times as above but on the other direction as before. So we have a search track that covers a wide area.

DEF crank => After shooting a missile turn left or right to bring the target next to the start or end angle of the radar to maximize geometric distance to target - next to it, never past it (SCOPE_EDGE_MARGIN_DEG inside the edge), or the radar loses the target.

DEF skate => After the missile hit or missed skate away (turn away from target and fly away). 

DEF banzai => go into close combat -> does not make much sense in this game -> skip?

Patrol -> fly along patrol route

Patrol -> radar set mode RWS

Patrol -> radar set mode RWS -> track ?
-> fly in direction of track
	-> Wait 2 radar scans
		-> track ?
			-> go STT ?
			-> continue Patrol
				-> STT track ?
					-> shoot & deploy decoy
						-> crank & deploy decoy
							-> skate/banzai

Patrol -> rwr warning ?
	-> Hunt: fly down the warning's bearing until the radar makes a real track.
	   An RWR gives a bearing, never a range, and hears an enemy radar far
	   beyond the range our radar can paint it at (emission ~ range², echo ~
	   range⁴), so the warning is a lead worth following, not a scare.
	   The bearing is remembered as a line SEGMENT: from where we heard it, out
	   to the RWR horizon of a search radar (signalPath.rwrHorizonPx, ~1180 px)
	   or the world edge if nearer - the emitter cannot be further than that, or
	   it could not have been heard. The ship steers ONTO the line (a point
	   200 px ahead on it), so a border turn does not leave it searching a strip
	   beside it. Every new hearing redraws the segment from where we are.
		-> by archetype: see "Heard, not held" below
		-> hunter (and everyone in a flight or on a route): radar searching (RWS)
		   all the way in if aggressive
		-> defensive: radar silent (EMCON) for the first 8 s, listening only,
		   then radiate. Only a hunt begun from patrol opens silent; one resumed
		   after losing a contact keeps radiating.
		-> confirmed track (painted twice, age >= 2) ?
			-> plan the attack (investigate): close on it in TWS - heard by the
			   target as a plain search, never a lock
				-> VIM-220: shoot from TWS once in reach
				-> VIM-177: take the STT lock only once the track is in the
				   177's reach (504 px); a lock from further out only hands the
				   target an early spike. A lock already held is kept.
				-> lock and shoot (see above)
		-> a single unconfirmed return (false alarm, flicker): keep hunting -
		   the beam sweeps down the bearing, a real target matures by itself
		-> whole segment flown, still no track -> Patrol
		   (no clock: at the 6 px/s patrol speed the old 20 s timer turned
		   back after ~120 px, a tenth of the way to where the emitter can be)
	(Missile seekers are not hunted — their bearing points at the weapon.
	 Radar cannot tell sides, so a friendly's radar is hunted too.)

Patrol -> rwr lock warning ?
	-> deploy decoy -> go in flanking direction (evade missile)


Different personalities for enemies: aggressive/defensive

Aggressive => attack enemy if tracked and try to shoot first, jamming
Defensive => try to evade, fly away from rwr warning direction, deploy decoys

The coin-flipped personality is now derived from the pilot's archetype (below):
hunter and gambler are aggressive, stalker and grinder defensive.


Archetypes, timings and difficulty (controller/pilot.ts, settings.ts, AiUnitController)
=======================================================================================

Doctrine is a per-ship choice a scene makes (`archetype` on the target/flight
factories); a difficulty (`Game.difficulty`) shifts reaction times, the mix and
what a pilot carries - never the physics: no speed cheats, no sensor bonus, the
simulation stays the referee.

  hunter    fast and loud. Jams on the approach (its strobe is the tell and it wants
            to rewrite your sweep). Tight timing band. Shoots from TWS the moment the
            track is good (commit delay ~0). Full throttle always.
  stalker   the ambush (below). Patrols silent. Never locks out of reach. Cold throttle
            (1/3) whenever the transmitter is dark. Keeps two clouds in reserve.
  gambler   wide, uneven timing bands. Feints at the end of a crank (below). Spends
            chaff freely: any seeker strobe at any range, no reserve, a shorter gap
            between clouds. Jams on the approach like the hunter: its strobe is the
            same tell, so the two are told apart by the crossing leg and the flank,
            not the RWR. (Without it the gambler lost the open: -0.35 over 144 duels,
            the opponents' VIM-220s locking it 97% of the time; with it -0.03, 72%.)
  grinder   patient. Commit delay before a VIM-220 leaves the rail, two clouds in
            reserve, 2/3 throttle on a silent approach, the jammer held for defence.
            (A flight flies its LEAD's archetype: "Flight plans" below.)

An unset archetype keeps the one coin flip the controller always drew: heads the
hunter, tails the grinder. Cargo is always a grinder and never feints or ambushes.

Timings are per-ship bands, not constants. Each ship draws one multiplier per
timing (STT lock delay 2500 ms, shot cooldown 2500 ms, crank 6 s, skate 3 s / 6 s by
personality, the silent part of a defensive hunt 8 s, the ambush's re-look) from
`centre x (1 +- spread)` of its archetype, times the difficulty's `timingScale`, once,
at construction, from an RNG seeded by the ship's id (never the global Math.random
stream the seeded tests share). A reaction latency (lock warning heard -> EVADE) and a
VIM-220 commit delay (TWS solution -> round away) are drawn the same way, and every
shot and chaff interval carries a jitter. A player who learned the rhythm of one ship
has learned that ship. With difficulty 'regular' the hunter and grinder bands are
centred on today's constants.

  difficulty   timing   reaction/commit   commit range   chaff cap   jammer   mix (hunter/stalker/gambler/grinder)
  rookie       x1.3     x1.6              0.75 of reach  2           no       .10 / 0 / .30 / .60
  regular      x1       x1                1.0            5           yes      .35 / .15 / .20 / .30
  veteran      x0.8     x0.6              1.0            5           yes      .30 / .30 / .15 / .25

`archetypeForRoll(difficulty, roll)` (settings.ts) walks a scene's own random draw
down the mix. `setReactionBias()` is the scene's rubber band on reaction and commit
delays alone.

Defending (EVADE and its neighbours)
- Reaction latency: a lock warning is acted on after the pilot's own latency, counted
  from the moment it first sounded (not again if the lock flickers while evading).
- Jam the attacker: the jammer's cone is JAMMER_CONE_DEG wide on the NOSE, so it
  cannot be aimed at a shooter behind us. If the shooter's RWR bearing is within 60 deg
  (aggressive) / 35 deg (defensive) of the nose, the pilot turns the nose onto it and
  holds it there for the turn plus JAM_DWELL_MS while the burst runs (nose-on is also
  the hull's smallest cross-section); beyond that it just runs. The jammer is aimed at a
  point projected 300 px down the RWR bearing: the RWR gives a bearing, never a
  position. Only against a lock on a ship ('lock', or a '7' guidance illuminator): no
  jammer of ours touches a missile seeker ('22'). Nose-on, a burst breaks locks from
  beyond ~400 px and is burned through inside ~300 px (the J/S contest is the
  receiver's, not ours).
- Jammer discretion: a running jammer strobes on every victim's RWR. The hunter and
  the gambler jam on the approach; everyone else keeps it for the window above. Rookies have none.
- Chaff, into the turn: the cloud goes once the nose has swung 15 deg off the heading
  the lock was heard on (or after 1.5 s if the turn is a long one), not under a ship
  that has not moved. 'urgent' (a lock) may spend the last cloud; 'elective' drops (after
  a shot, against a seeker) keep the archetype's reserve - except a ship out of missiles,
  which lays it dense and runs. The difficulty caps the clouds one pilot will spend.
- Seeker search: a missile designation heard on the RWR, not locked (the VIM-220's seeker
  is searching, not yet on the hull) earns a cloud after the reaction time, another after
  4 s while it is still searching. The RWR carries bearing, designation and lock state
  only - no range, no signal strength - so the range is reckoned: the seeker wakes at its
  activation range (250 px) and closes at its speed, and the time since first heard says
  how far it has come. Inside 100 px reckoned, no cloud (the chaff cell narrows with
  range while the hull's echo does not: burn-through, and no time to be fooled). The
  gambler drops regardless. NEVER chaff against a platform's search radar (the V0 Jev
  lesson: search is not a threat, only the lock is).
- Search versus lock: the controller keeps them apart (`threat()`: none / search / lock /
  missile). The Doppler notch protects against a search radar's sweep and not against a
  dwell on one target, so a lock is answered by the evade, a search is not.
- Open space (controller/missileDefense.ts). After the normal reaction delay,
  a fresh locked 22 takes priority over a 7 and interrupts a nose-on jam turn.
  The wing's assigned break and a route to cover still take priority. Ordinary
  locks, rookies, cargo and crippled ships keep the usual beam or cold response.
- Against a 7 or 22, regular pilots aim 25 degrees off directly away. Veterans
  reverse each time they reach that offset, forcing repeated course corrections.
  They fly through the usual turn, terrain, formation and border constraints.
- Only a 22 gives a seeker clock. After the nominal activation-to-impact time
  less three seconds (about 5.3 s of lock), commit to one 75-degree offset.
  Reverse through the outbound heading if already running away, or turn toward
  the nearer beam if still facing the threat. A 7 gives the launcher's bearing
  and no terminal timing. No pilot reads a missile position, fuel or target ID.
  Search-only reports suspend the maneuver. A 350 ms gap or change of source
  clears the plan. A salvo keeps the current seeker while fresh.

Cover (B.1-B.3, controller/coverPilot.ts over coverScout.ts). Each controller has a
CoverPilot (a CoverScout on the scene's terrainBodies()/gasVolumes()); the flight shares
the lead's scout (Flight.setCoverScout). It asks at most every 400 ms and flies the last
answer between. A scene with no scenery answers null/"no change" and every behaviour
below falls out as the old one.
- Terrain avoidance: every steer (turnTowardAngle: patrol ladder, cargo circle, formation,
  evade...) goes through CoverScout.clearHeading. Breakaway from the lead included.
- Under a LOCK (B.1/B.2): EVADE flies the shadow heading (a rock between us and the RWR
  bearing, projected 600 px out), else the gas route; the nearest first. Reaching it
  (plan.inCover) puts the transmitter in EMCON and throttle to 0 (the hull holds station
  behind the rock: a drifting hull flies on into it). With no plan, use the open-space defense above.
  The notch is never used against a lock: it is a search-mode filter.
- Searched, not locked (B.3): only DEFENSIVE archetypes (stalker, grinder), in PATROL,
  HUNT or INVESTIGATE, fly the beam heading when the scout says the hull stands in clutter
  (within the CFAR reference window of a rock, inside a gas band, or in its own chaff,
  15 s old at most). Searched is not a general EVADE: that was tuned away.
- SKATE (B.1/B.2): bug out to shadow or gas against the last contact position; dark and
  still while in it. INVESTIGATE with a search radar on us and a gas band: route through
  the band (silent inside), not again for 20 s once out. A gas plan remembers its far-side
  exit; PATROL, HUNT and REACQUIRE fly to it (radar RWS) for 25 s for the follow-up shot.
- Flights (F.1): when both members defend the flight orders the wing to break (cover or
  outboard, Flight.breakOrder); the wing's EVADE flies the break (terrain avoidance on)
  and goes dark at the cover point. The lead's crank stays geometric.

Opponent model (A.2, controller/playerModel.ts). One per pilot, fed from the RWR and the
tracks only: a seeker designation heard (ARH if an emitter was heard in the last 6 s, 'none'
if it came unannounced), a '7' illuminator (SARH), whether a lock was heard in the last 6 s
(shot off a lock or a search track), jamming strobes, the approach aspect its track shows,
and its own evade side. It is read in four places: commitRangeFactor scales inReach
(a chaff-happy or jamming opponent: commit from nearer), trustTwsShotEarly halves the
VIM-220 commit delay, expectsSilentShot holds the cold throttle, preferredEvadeSide
overrides the evade coin flip (the one global draw is still made). A break counts as a
clean win only if a seeker was heard during it and went away. Not fed: chaff clouds
(the radar logs them as clutter but exposes no accessor).

Countermeasures (controller/countermeasures.ts) own the chaff dispenser and the jammer
(reserve, cap, cooldown, the jam window, the seeker-search chaff). The controller asks.

The silent hunter (D.2, controller/irInterceptor.ts). A hull with an IRST fitted
(radar.getIrst()) and a VIM-90 aboard flies the silent variant: the
radar sits in IRST mode (transmitter dark, as EMCON) in PATROL/HUNT/INVESTIGATE, so the
target's RWR hears no search strobe and no lock warning. The head's bearing is all it has
(no range): the nose goes on the contact (which keeps it inside the seeker's 45 deg
gimbal), the head locks what is within 10 deg of the nose, and the shot gate mirrors
FireControl.fireVim90: lock held, lock bearing inside IR_SEEKER_GIMBAL_DEG, retried every
0.3 s (the seeker itself needs heat above its threshold inside 400 px, so the round goes
when the closing range allows it). After a shot: SKATE, still silent. If the head holds
nothing for 30 s (cold target, gas) the pilot falls back to the radar doctrine for 20 s.
A lock heard on us still pre-empts (EVADE). Missiles left counts the VIM-90.

Feint (gambler, C.4). A gambler's crank runs normally to 25 % of its length, then
holds the FAR edge of the beam until 75 %, then returns to its own side. The contact
stays inside the cone throughout (it passes through the nose). What it buys is aspect
and a course the target's track has to follow, NOT a starved lock: a hull's line of
sight from the target swings at speed / range, and a cruiser's 0.1 px/step is 6 px/s,
which only passes the antenna servo's ANTENNA_SLEW_RATE_DEG_PER_SEC (20) inside ~17 px,
inside the hull. The test "the feint swings the line of sight far slower than the lock
servo follows" measures it (0.5 deg/s peak). Honest result of the Verify line: a feint
cannot starve a lock by geometry in this sim; jamming and chaff starve it.

Approach shaping (lone ships; a flight's geometry is the Flight's). INVESTIGATE and ENGAGE
steer by the weapon loaded: a VIM-177 (guided on our own lock to the impact) comes in on a
collision course - the aim point leads a moving track by 20 % of the range; a VIM-220
(fire-and-forget) lags 12 deg to one side of the line of sight while outside reach, which
keeps the closing rate moderate and the contact inside the TWS cone, and holds back to 0.7
throttle while the track is still maturing short of reach.

Thermal discipline (D.1). The plume's heat scales with throttle (Ship.irIntensityToward
reads the ship's current speed, which the controller now sets: velocity set behind its
back would leave a cold ship glowing). Whenever the transmitter is dark and the ship is
free to choose its speed - the silent first part of a defensive hunt, a link-cued silent
investigate, the stalker's skate - it flies the archetype's cold
throttle (hunter/gambler 1, grinder 2/3, stalker 1/3). From astern a stalker listening
shows 0.36 of a hot hull's signature. A wingman holding station keeps the flight's throttle.

Staying outside the IRST's window (20 deg across the target's nose) is not doctrine: the
numbers say a cruiser cannot do it. Nose-on at 550 px, getting 10 deg round the nose is
97 px of sideways travel: 16 s at full cruise (6 px/s), 48 s at a stalker's cold throttle,
and the target undoes it by turning its nose 10 deg. With the transmitter on, our own cone
(24 deg off the nose in RWS) allows ln(700/504) x tan 24 = 8 deg between the ring and a
VIM-177's reach, and a radiating ship is heard by then anyway. Cold throttle is what pays.

Heard, not held (ArchetypeDoctrine.rwrResponse, controller/bearingHunt.ts)
An RWR gives a bearing and no range. Each pilot does something else with half a
picture; a lone ship with no route to fly only (a raid does not stop to listen, a
flight's plan is the Flight's):
  hunter   chase: down the bearing, radiating. Its own radar will make the range.
  gambler  cross: transmitter off, 70 deg off the bearing to one side, until two
           bearings cross (modules/emitterLocator.ts: least squares, needs the bearing to
           have swung 10 deg, about 45 s at cruise against an emitter 900 px off), 45 s
           are up or the emitter has been silent 10 s. Then down the bearing; with a fix
           outside its own ring it stays dark until inside, and searches only 1.3x the fix.
           The crossing assumes the emitter stood still: one that moved plots wrong, so
           a fix is a place to look, never a firing solution.
  grinder  hold: stops (throttle 0, nose on the line, EMCON) and lets it come. Hearing
           falls with range^2 and the echo with range^4, so where a radar is first heard
           its owner mostly cannot track us. A 2.4 s RWS look every 14.4 s; after about
           45 s it hunts. In clutter it beams instead (B.3) and keeps its way on.
  stalker  with cover at hand the ambush (below); in the open it hunts silent for the
           defensive 8 s, then radiates.
A plan that has run out is not started again for 60 s.

What kind of signal (modules/rwr.ts: RwrContact.kind, revisitMs)
  surveillance  a dome scan: never shoots, cannot be killed. Only the hunter goes to it
                (for the fighters it serves); nobody else answers it.
  transport     a hauler's set (type 'cargo'; an ARMED hauler carries a fighter's set and
                sounds like one). Not a threat: no crossing, no holding.
  fighter       the plans above.
  tracked       the mean interval between main-beam paints falls to RWR_TWS_REVISIT_MS
                (870; a TWS leg is 750 ms, an RWS leg 1000): the emitter has narrowed its scan onto us,
                the only warning a TWS shot gives. Hiding by silence is over: gambler and
                grinder drop the plan and hunt radiating, the stalker leaves the ambush,
                the hunter (and the gambler, once its plan is dropped) jams down the bearing. A listener at the sector's edge hears one
                paint per two legs and reads as searched.

Working a track out of reach (ArchetypeDoctrine.trackWork)
  hunter   press: collision course and full throttle, whatever the weapon.
  gambler  flank: the contact at the edge of its own scope (minus the margin) until in
           reach. Lone, unrouted.
  stalker  stalk: with cover at hand (the ambush, below) goes dark into it and lets the
           track come, nose on where its course puts it (remembered 60 s). In the open
           it closes like anyone with that weapon. Lone, unrouted.
  grinder  hold: a closing contact (within 60 deg of us) is let come for up to 30 s;
           inside 0.9 of reach it stops. One that does not come is closed on.
           Heading by the weapon, as below. Lone, unrouted.

The ambush (B.4, stalker, state AMBUSH; controller/ambush.ts)
  cue:     an RWR bearing heard, or a track held out of reach; a VIM-220 on the rail; a
           lone ship with no route; not locked and not in somebody's TWS; and a rock's
           shadow within about 40 s of flight (CoverPilot.lair).
  patrol:  a stalker patrols with the transmitter dark, a two-sweep RWS look every ~20 s
           (jittered); no RWS strobe between looks.
  go:      EMCON, full cruise, to the shadow point picked on entry.
  wait:    throttle off, nose on the target's line, dark. A look from inside a shadow only
           paints the rock, so it looks when the line opens: the chart says the rock no
           longer stands on the heard bearing (an RWR here hears through rock). At most 45 s.
  pop:     TWS for 2.4 s (about two TWS sweeps, plus the settle). A mature track
           inside the VIM-220's reach -> ENGAGE and the round goes: heard by the target as a
           plain search, never a lock, and it was dark before. Nothing in reach -> dark
           again, next look after the ship's re-look time (2 s band); AMBUSH_MAX_POPS (4).
  off:     looks or patience spent, or found (TWS on us): it fights in the open and
           ambushes nobody for 30 s. A lock is EVADE as ever.
  after:   the moment the round is away the stalker does not crank (the round flies on to
           the last position it was given and a transmitter up to crank is the tell): it
           goes to SKATE, which for the ambusher is EMCON at cold throttle, away from the shot.
  Why only in cover: dark in the open it gave up its own radar inside the other's beam. In
  144 duels a side against the other three archetypes it scored -0.17 ambushing in the open
  and +0.41 without (win 1, loss -1), and never got a shot off in 40 % of them. Not the gas: the band
  taxes the stalker's own look out and back as much as it hides the hull (-0.53 against
  -0.32 without). Behind rocks the ambush costs nothing measurable.



IFF (AI)
- Every AI radar is autonomous for IFF: it interrogates matured tracks as they
  mature and re-asks every IFF_AUTO_INTERVAL_MS. Fire control is handed no track
  that answered friendly, so same-side ships outside one flight (skirmish) no
  longer engage each other (a track younger than two scans has not been asked
  yet and can still be fired on). A friendly-reply track is also out of getHostileTracks(),
  so it is not a contact to investigate or share on the flight link. No reply is
  'unknown', treated as hostile.
- Campaign levels have IFF off (Game.iffAvailable()), so none of this applies there.

Flights
=======

A flight is a two-ship element (`controller/flight.ts`, created with
`scene.add.flight(...)`): a LEAD that makes the decisions and a WINGMAN that flies on it. The Flight holds the roster, the station geometry and the intra-flight
datalink; it never runs per frame — each ship still runs its own radar and
controller.

Formation (wing)
  Lead alive and no enemy lock on us -> FORMATION
  Enemy fire-control lock on us      -> EVADE (self-defence pre-empts the lead)
  Lead destroyed                     -> the wing is a single ship again: normal
                                        doctrine (PATROL / HUNT / INVESTIGATE ...)
- FORMATION steers to a station fixed in the lead's body frame
  (`formationSettings`: 80 px abeam, 0 back). Far from it the wing points at
  the station; inside CAPTURE_PX it flies the lead's heading nudged by its
  lateral error. Throttle follows the along-track error: up to
  CATCHUP_SPEED_FACTOR x cruise to regain station, down to MIN_SPEED_FACTOR
  when ahead. Its radar stays in RWS unless the flight orders it silent
  (`Flight.wingRadar = 'silent'`: EMCON on the net, the footing for shooter/cover).
  It leaves FORMATION only to prosecute a target the sort gave it (below).
- Collisions: a cruiser's turn radius is speed / turn rate (about 19 px at the
  0.1 patrol speed), so the lead pivots almost on the spot and swings its hull
  toward a wing on the inside of the turn. Inside BREAKAWAY_PX of the lead the
  wing abandons its station and flies directly away from it (holding its thrust
  while its nose still points at the lead - it cannot turn out in the room left), in any state
  (EVADE and the border turn included), then rejoins. Spacing 80 px plus that
  guard keeps the closest approach above ~55 px in the tests (hulls are ~28 px
  across).
- Radar picture of the pair: abreast, a flight is held as ONE track by a
  nose-on radar (the tracking computer associates returns within
  TRACK_GATE_RADIUS_PX = 200 of a track with that track), and as two once the
  wing is more than that apart. The beam's resolution cell
  (S / tan 3 deg = ~1500 px for S = 80) would only matter if the gate did not
  act first.

Friend and foe: PPLI
- A radar cannot tell sides: a track is geometry, an RWR contact a bearing.
  Each member's terminal broadcasts its PPLI (id, position, velocity) into the
  flight's `FlightDatalink` every frame, whatever its radar is doing (EMCON
  included - the link is not a radar emission).
- Tracks: after every radar update a datalinked radar tags each track within
  PPLI_CORRELATION_PX (+ the member's speed x PPLI_SCAN_LAG_MS) of a wingman's
  PPLI as `friendly`. The track stays in the tracking computer (a real echo,
  it still shadows what is behind it) but is withheld from fire control
  (`displayedTracks`: no lock, no VIM-220 shot, no guidance onto it) and from
  the AI (`getHostileTracks`: never investigated or engaged).
- RWR: an emitter whose bearing lies within RWR_BEARING_ACCURACY_DEG of a
  wingman's bearing is the wingman's radar and is hidden from the warning
  picture - not hunted, not evaded (a lock from it never means EVADE). Only *search* emitters are filtered: a lock and a missile
  seeker are never friends (a flight's fire control cannot lock a datalinked
  wingman, so a lock on us is an enemy's, and EVADE must fire even when it sits
  behind the wingman). Limitation, on purpose: a real searching enemy exactly
  behind the wingman's bearing, or a hostile track within the correlation gate
  of the wingman, is masked.
- The player's radar has no datalink and behaves as before.

Shared picture
- Every frame each member puts its matured (LINK_TRACK_MIN_AGE_SCANS) hostile
  tracks on the link, replacing what it sent before; a report not refreshed for
  LINK_TRACK_STALE_MS drops out. A radar in EMCON holds no tracks and sends none.
- Reports within LINK_TRACK_CORRELATION_PX (the tracker's 200 px gate) are one
  target; the fused list is built only from the link, in a fixed order.

Sort (`Flight.assignmentFor`)
  2+ groups -> lead takes the left-most, wing the right-most (azimuth off the
               lead->picture axis, so crank/skate turns cannot swap them)
  1 group   -> lead takes it; the wing has nothing to sort and stays in FORMATION
- Lead: works its group (its own track in it; falls back to its best track if it
  holds none there). Its TWS shots are confined to that track.
- Wing, sorted group, own track on it -> the normal cycle on that track
  (INVESTIGATE -> TWS -> ENGAGE -> CRANK -> SKATE), confined to it.
- Wing, sorted group, no own track, lead's link track available -> cued
  (`contactViaLink`): INVESTIGATE closes on the link track in EMCON; once the
  track is inside the *wing's* ring and a VIM-220 is on the rail -> ENGAGE
  = launch on remote (`Radar.shootOnRemote`). The wing has no VIM-177 remote
  option: with only 177s it radiates in RWS to find the target itself.
- After the shot: CRANK / SKATE as usual, then back to FORMATION once the group
  is gone from the picture, or the wing is out of missiles.

Launch on remote
- The one exception to "fire control sees only displayedTracks()": a named path
  (`FireControl.shootOnRemote`) taking a track off the link, fresh and inside the
  shooter's RADAR_DEFAULT_RANGE_PX. The missile is guided mid-course from the
  link while the lead holds the track (and it stays inside the wing's ring);
  when the link track is lost it flies on, as if its launching radar had lost
  the track. The target's RWR never hears the wing's radar before the launch.

Tactics (`Flight.tactic`, chosen by `Flight.chooseTactic()`)
The tactic is the flight's one plan for one group of targets. The lead's side
decides it by the doctrine below, and it is built only from the shared picture and the members' stores and
states, never from the entity list. The wing never decides; it executes the
orders (`Flight.ordersFor`: may it shoot, must it stay silent) and the geometry
(`Flight.closing`) and picks its state as it always does.

  Picture empty for PICTURE_HOLD_MS (8 s once rounds are away)  -> formation
  2+ groups                          -> formation; the sort gives each member its own
  1 group, lead holds no track of it -> formation; the wing's track is a CUE: the
                                        lead points at it and radiates to look, but
                                        has nothing to shoot on (wing -> lead cueing)
  1 group, lead holds a track:
    neither member has a round       -> formation
    only one has rounds              -> shooterCover (the armed one shoots)
    both armed, rounds already fired this fight  -> grinder
    both armed, nothing fired:
      group farther than BRACKET_ENTRY_PX  -> bracket   (room to split first)
      nearer, wing holds a VIM-220         -> shooterCover (the quiet shot)
      nearer, wing has none                -> grinder
  Opener tactics are sticky: bracket and shooterCover stay until a round has been
  fired; then the fight is a grinder, and stays one.

  formation     the Phase 1/2 behaviour (above). While the plan is being settled
                (1 group, lead holds it) nobody fires and a wing that can fly a
                VIM-220 on the link already holds EMCON.
  shooterCover  The lead radiates (TWS) and holds the track; the wing is silent and
                makes the shot on remote. The lead does not shoot while the wing
                has a VIM-220 (it does once the wing is dry). The wing stays on its
                station abeam of the lead - it closes with the lead, not on the
                group, so the two never converge on one point. Why: the target's
                RWR shows one emitter, the lead; the shooter is the one it never
                heard.
  bracket       Both radiate. Each swings out to its own side of the axis from the
                flight's centre to the group, to BRACKET_HALF_ANGLE_DEG (60) off it,
                pointing at most BRACKET_MAX_LOS_OFFSET_DEG off the line of sight
                so the group stays in its TWS cone; then it flies straight in
                along its ray. Opening outward from each other they never cross
                (lead and wing mirrored). Why: past the 30 degree RWS half-azimuth
                the target cannot keep both in one scan. Nobody shoots until the
                pair is BRACKET_SPLIT_DEG (35) apart as the group sees it, or a
                member is within BRACKET_ABANDON_PX of the group. Both may then
                shoot at the one group (the Phase 2 confinement to a member's own
                sorted track still applies when there are two groups).
  grinder       Both committed; steady pressure. One shot-taker token: the member
                that did not shoot last (the other when it is dry). The holder
                shoots and cranks; the other closes and holds fire; the token
                then passes. The bracket's divergence is kept, so the shooter's
                crank does not turn across its partner. The token outlives a
                break in the picture.

Flight plans (Flight.setLeadArchetype, chooseTactic, abort, phase)
The lead's archetype picks the opener; a human lead or none flies the hunter's.
  hunter   the table above (bracket far, quiet shot near). Presses until dry.
  stalker  shooterCover at any range, if the wing has a VIM-220: the silent wing goes out
           to its own side and in, holds its shot to 450 px; the radiating lead hangs back
           at 0.6. The one emitter the target hears is the far one.
  gambler  feint, if the wing has a VIM-220 and the group is beyond 450 px: the lead runs
           in, at 450 px (or when locked: that is what it came for) breaks outboard to its
           scope's edge, and only then is the silent wing cleared. Nearer: shooterCover.
  grinder  grinder from the first shot, standing off at 380 px instead of 200.
Phases (read-only): search, sort, commit, shoot, support, press, leave.
Abort rules, stalker and gambler only, acted on at once (no dwell): the silent wing is
locked before the shot, or 120 s without one -> the gambler presses (grinder), the stalker
leaves; a stalker flight that has fired and holds no VIM-220 -> leaves. Leaving: the lead
skates and the wing holds formation on it for 15 s, nobody shoots. A beaten opener is not
tried again in that fight.

- Collision safety beyond break-away (all tactics): a closing member holds
  STANDOFF_PX (200) off the group rather than ramming it; the wing looks ahead
  (`Flight.onCollisionCourse`: closest approach under PREDICT_CLEAR_PX within
  PREDICT_HORIZON_FRAMES) and sidesteps SIDESTEP_DEG off the lead's heading to the
  side it is already on - run for it if ahead of the lead, drop back if behind -
  before break-away would be too late for a 0.3 deg/frame turn; and a wing that
  comes back well over on the side its station is not on takes that side instead
  of crossing behind the lead's tail (`swapSidesIfNeeded`; never in shooterCover or
  bracket, whose geometry is the sides, and not twice within SWAP_COOLDOWN_MS).
- Cranking is outboard: in a flight each member cranks away from its partner
  (`Flight.outboardSide`), not toward the world centre, so two ships that fire
  together do not turn across one another. Break-away (above) still guards the
  hulls in every tactic.
- Keeping the contact on the scope (all tactics, every member): whenever a
  member turns its nose off a contact its own radar holds - the crank, the
  bracket's split - it turns no further than keeps the contact
  SCOPE_EDGE_MARGIN_DEG (6) inside the edge of the cone its radar can hold it in
  (`Radar.holdingHalfAzimuthDeg`: 30 in RWS and STT, 22.5 in TWS). The crank
  offset *is* that edge (24 / 16.5 deg), and the controller clamps the heading
  `Flight.closing` asks for to it (`AiUnitController.closeOn`), so the bracket
  opens as wide as the member's scope allows and no wider. The margin is there
  because the bearing it steers by is a scan old, a crossing target walks on,
  and the turn rate lags the command. Past the edge the beam never visits the
  contact again, the track ages out, and the attack used to stop there. A
  contact worked off the link, or with the transmitter off, has no cone of the
  member's own to keep and is not clamped.
- REACQUIRE (flight members only): a member that loses its own matured contact
  anyway (out-turned anyway, chaff, a rock) remembers where it last held it and
  turns back in towards that point, radar in RWS, for REACQUIRE_MEMORY_MS
  (10 s): from CRANK while the crank window is still open, and in place of
  FORMATION / HUNT / PATROL otherwise. It ends when the contact is back on the
  scope (INVESTIGATE), the memory runs out, or the member gets within
  REACQUIRE_ARRIVAL_PX (150) of the point. Turning away on purpose (SKATE,
  EVADE) forgets the contact. A lone ship keeps the old doctrine: lost track
  after the shot means skate.
- Hysteresis: the doctrine is reviewed every REVIEW_MS (500 ms) and a new answer
  must stand for DWELL_MS (1.5 s) before the flight acts on it; a blink of the
  picture is "no opinion" and leaves a change of mind in progress alone. A track
  the lead lost for under PICTURE_HOLD_MS still counts as held.
- Sort stability: the sort works from a held picture. A group that blinks out of
  the link keeps its place (and its assignment) until it has been missing for
  PICTURE_HOLD_MS (8 s ENGAGED_HOLD_MS once rounds are away - a pair that has shot
  is cranking away, which is when its radars lose the group). A fight that breaks
  off and re-forms within ENGAGEMENT_MEMORY_MS (60 s) resumes as the grinder.
- STT collapse: a lead that locks for a VIM-177 keeps one track, and renumbers
  the rest when the lock is dropped. A wing's remote-launched missile is
  guided by the mate's track number, so it would be orphaned. It re-associates
  once with the link track nearest the target's last position (the 200 px
  correlation gate) and takes the new number; with nothing near, it flies to the
  last link position rather than straight on. Holding fire (the cover) never
  locks - it stays in TWS.
- Seeker PPLI: the wingman's hull is in the seeker's world (it reflects and can be
  hit). A VIM-220 is handed its launcher's PPLI picture of the flight every frame
  (the datalink uplink) and its seeker neither locks nor re-acquires a return that
  correlates with a mate's PPLI - geometry only, the radars' own correlation gate.
  The picture is refreshed only while the launcher lives; with the shooter dead it
  ages out after PPLI_STALE_MS (500 ms) and the seeker can lock a mate.
- Shooter deconfliction (`Flight.clearToFire`, used by the controller before any
  shot, own track or remote): hold fire when a mate is inside the target's PPLI
  correlation gate, or inside the cone the round would search once its seeker wakes
  (ACTIVE_RADAR_ACTIVATION_RANGE short of the target on the shooter's line,
  +/- ACTIVE_RADAR_AZIMUTH, out to ACTIVE_RADAR_RANGE). Bracket and cover geometry
  keep the mate out of it; if not, the shot waits. A missile that still meets a
  mate is friendly fire and nothing prevents it.
- Participant status: each member publishes a status page (stance: in formation /
  engaged / defending, and its missile count) on the link every frame, next to its
  PPLI. It is how the flight knows both are defending
  (the split under threat); a page is void once it has been quiet for PPLI_STALE_MS.

Damage (G.4, only where Game.fragDamage() is on: Escort)
========================================================
- A hull under 70 % integrity is crippled: 1/3 throttle at most, haulers included.
- A crippled warship is out of the fight whatever its archetype: EVADE
  under a lock, else SKATE. It lays one cloud when hurt, keeps no chaff reserve and
  drops at the eager interval (the difficulty's cap still holds).
- The player's ship loses integrity but not throttle.

The trickster (F.2, Level 3)
============================
Once, when both raiders fly armed and one of them hears the player, raider 1 puts a
false participant on the raid's net for 12 s. Disco reads that net (orange corners on
the scope: claims, not echoes). The flight's own picture never holds the lie.

Rubber band (E.2): each win or loss of a session moves every pilot's reaction and
commit delays by 8 %, three steps at most (Game.reactionBias()).

Jev (removed 2026-11-25)
========================

A cruiser could be handed a decision model (Jev, a classifier asked over the network in
DEV builds only) to choose its state, its yes/no calls (fire, chaff, jam, commit) and a
flight lead's tactic, with the doctrine above as the fallback. Why it went:
- It did not win more than the doctrine (the 512-seed run below).
- It could not ship (no place for the key), so dev and release played different opponents.
- It saw only aggressive / defensive, and a ship flying it never ambushed: it flattened
  the archetypes. Every ship now flies the doctrine, varied by its archetype.
The measurements are kept; the code they name is gone.

Tuning log (2026-10-12, 26 recorded duel pictures, each asked in two option
orders, compared with what the doctrine above would do)

  | variant                                   | mean conf | >= 50 % | = doctrine | EVADE on mere search |
  |-------------------------------------------|-----------|---------|------------|----------------------|
  | V0 criteria say what a state *does*       | 0.71      | 81 %    | 37 %       | 33 of 52             |
  | V1 criteria say *when to choose* it       | 0.81      | 94 %    | 85 %       | 0                    |
  | V2 V1 + engagement cycle in the question  | 0.84      | 92 %    | 90 %       | 0                    |
  | V3 V2 + `skate` progress in the picture   | 0.81      | 87 %    | 93 %       | 0                    |

  (V3 ran on 30 cases — each skating picture twice, mid-run and run complete —
  so its columns are not directly comparable with V0–V2's 26.)

- V0 evaded on any RWR search and threw all its chaff at radars that were
  not even locked. Saying when chaff is worth it fixed it completely.
- Without the skate timer Jev guessed when a run ends. With it, mid-run
  pictures are always SKATE; the remaining misses are the instant a run ends,
  where Jev answers 29–47 % — below the gate, so doctrine takes those, which
  is what the confidence gate is for.
- Jev leans toward the first option, so options are shuffled per ask.

Tuning log, binary calls (2026-11-24, E.3). 192 scripted duels, a picture every 750 ms,
folded to one per band; each question asked in both option orders. "= rule" compares the
answers at or above the 50 % gate with the doctrine written as a rule (pictures it has no
clear rule for are left out). Set A was tuned on and B chose V3; C was touched once, at
the end. Cells are A / B / C.

  | call           | V0 = rule        | V0 >= 50 %      | V3 = rule         | V3 >= 50 %     |
  |----------------|------------------|-----------------|-------------------|----------------|
  | fire_now       | 64 / 66 / 70 %   | 100/100/100 %   | 100 / 100 / 100 % | 92 / 86 / 88 % |
  | chaff_now      | 100 / 100 / 100 %| 100/100/100 %   | unchanged         | unchanged      |
  | jam_now        | 92 / 92 / 92 %   | 84 / 75 / 69 %  | 100 / 100 / 100 % | 99 / 91 / 93 % |
  | hold_or_commit | 33 / 11 / 31 %   | 48 / 38 / 38 %  | 100 / 100 / 100 % | 68 / 70 / 72 % |

- The rule: attack calls yes in ENGAGE / INVESTIGATE with a mature solution, no in CRANK
  and SKATE (what the recordings show: 0 shots within 3 s from 69 SKATE pictures in A+B, a few
  percent from CRANK); chaff yes under a lock or an inbound missile; jam yes only under a
  lock. The rule and the criteria were written by the same hand, so 100 % says Jev follows
  the doctrine's words, not that the doctrine is best.
- V1 named the states in the criteria; V2 also put the cycle in the two attack questions
  (that is what fixed hold_or_commit: 79 % to 100 % on A); V3 dropped "our missile is
  flying" as a reason not to fire, which had vetoed the VIM-177 behind a VIM-220.
- V0 jammed inbound seekers. A jammer does nothing to one (see threat()).
- chaff_now scored no pictures where the right answer is no: the code does not offer them.
- Duels, 128 paired one-on-ones, won / lost / drawn, answers applied with no network
  delay: no answers 63/51/14, V0 calls 64/47/17, V3 calls 62/48/18, V3 calls and Jev's
  states 66/38/24. The calls do not change who wins; the last arm's fewer losses
  (30 lost duels became not lost, 17 the other way, p ~ 0.08) were a hint that the larger
  run below did not confirm.
- Repeat, 512 fresh seeds per arm (2026-11-25, primary test fixed beforehand: lost duels,
  calls + states against no answers), won / lost / drawn: no answers 239/206/67, V3 calls
  235/206/71, Jev's states alone 214/231/67, V3 calls and Jev's states 251/196/65.
  Primary: 111 lost duels became not lost, 101 the other way, p = 0.54. Score (win 1,
  loss -1) +0.04 +- 0.11 (95 %) a duel, so a small gain or loss is not excluded.
  States alone: -0.10 +- 0.10 (p = 0.10). Secondary, not planned: the V3 calls on top of
  Jev's states against the states alone, 89 lost duels gone and 54 new (p = 0.004, with
  several pairs compared): the calls seem to make up for what the states cost.

Decision table (2026-11-24, E.4)

E.4 was run: 64 scripted duels recorded (`PictureRecorder`), 2014 asks folded to
377 distinct pictures, each put to Jev twice in different option orders (754
requests; an answer is kept only if both agree). 362 pictures got an agreed
state, 298 of them at `MIN_CONFIDENCE` or above. Then 64 held-out one-on-one
duels (other seeds, archetypes drawn for both sides), subject against the
scripted doctrine:

| Subject | Won | Lost | Draw |
|---|---|---|---|
| scripted doctrine | 28 | 30 | 6 |
| Jev table | 19 | 39 | 6 |

The table lost, so it was never wired in: the rule was that it must beat the
doctrine. Two possible reasons: a ship with a tactician never ambushes, and the recorded pictures
are the ones a *doctrine* pilot meets, so once the table flies the ship it drifts
into pictures nobody asked about (about half of its lookups missed).
