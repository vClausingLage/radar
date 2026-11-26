# Improvement ideas — gameplay, AI and player experience

Analysis date: 2026-11-23. Companion to `TO_DO.md` and `decision_tree.md`.
Every idea names the module that owns it (structure mirrors hardware), the
radar/physics reasoning, and how to verify it. Tick boxes as work lands.

Effort legend: **S** = a session, **M** = a few sessions, **L** = a project.

## Priority quick-reference

| # | Idea | Where | Effort |
|---|---|---|---|
| 1 | AI defends back: jam its own attacker, chaff on seeker search, per-ship timing variance | §A, §C, §E | S–M |
| 2 | AI uses the environment: shadow headings, gas cover, beaming in clutter, silent ambush | §B | M |
| 3 | Free-play theatres with rocks + gas, ENTER retry, scenario-as-lesson slots | §D.3 | S–M |
| 4 | Feedback holes: missile-lost/ballistic callouts, chaff count, speed-scaled vectors, aspect readout | §G | S |
| 5 | GCI bullseye + vectoring + missing clips | §H | M |

---

## A. AI: kill the metronome — a pilot model of the player

### A.1 Per-ship reaction timing (variance, not luck) — S
- [x] Give each AI ship `reactionLatency` and `commitDelay` drawn from a
  distribution at construction (aggressive: tight and fast; defensive: slow and
  long), plus a small jitter on the shoot/lock/chaff decisions.
- **Why:** today every ship runs the same constants (`STT_LOCK_DELAY_MS`,
  `FIRE_COOLDOWN_MS`, `CRANK_DURATION_MS`, `SKATE` 3/6 s, silent-hunt 8 s in
  `aiUnitController.ts`). A player learns the rhythm once and can count down to
  the red spike. One draw in the constructor destroys the tell.
- **Owner:** `controller/aiUnitController.ts` (fields), `settings.ts`
  (distributions), doctrine in `decision_tree.md` updated to "timings are
  per-ship bands, not constants".
- **Verify:** scripted duel test: same picture, two personalities, assert shot
  timing differs beyond the jitter band; `flightTests.ts` style.

### A.2 Player model — remember what you did last fight — M
- [x] A small `PlayerModel` per AI (scene-owned or flight-owned): per encounter,
  record the last weapon signature heard on its RWR (SARH "7" vs ARH "22" vs
  nothing), chaff strokes seen, jamming strokes seen, the player's typical
  approach aspect, and shots fired vs tracks held.
- [x] Feed it into the shoot gate: player chaff-happy → lock and commit from a
  better range / later; player shoots from TWS without locking → trust the TWS
  shot earlier; player has been silent (EMCON/IRST) → assume a 90 is coming and
  manage throttle (see §D.2).
- [x] Feed it into EVADE: if the player's last two locks ended in the AI
  dropping chaff *and* turning, don't repeat the same turn direction.
- **Why:** "the AI notices what you do and stops falling for the same trick
  twice" is the behaviour most people mean by *better AI*. It is doctrine, not
  physics: the RWR already hands every stroke type to the controller
  (`RwrContact.isJammer`, missile designations), the tracks already carry
  age/confidence. No new sensor needed.
- **Owner:** `controller/aiUnitController.ts` (the model object), constants in
  `settings.ts`.
- **Verify:** scripted test: a "player" entity that repeats one tactic vs one
  that varies; assert the AI's counter (chaff use, turn side, commit range)
  changes between the two.

### A.3 Aspect play and lead pursuit on the approach — M
- [x] `closeOn()` aims straight at the (scan-old) track position; add a
  preferred approach aspect per weapon: for the 177, come in so the lock is
  taken from a favourable range; for the 220, keep closing rate moderate so the
  track stays mature inside the ring rather than arriving at it.
- **Why:** straight-in nose-on shots are predictable and waste the missile
  envelope; the seeker's ±30° activation cone is already the closest the AI
  gets to aspect today. A few degrees of approach shaping changes where the
  player's crank has to go.
- **Owner:** `aiUnitController.ts` INVESTIGATE/ENGAGE steering.
- **Verify:** duel recording: approach bearings differ per weapon loaded;
  hit-rate of AI vs a static drone unchanged or better (the sim is the referee).

---

## B. AI: make the environment a weapon

The controller never reads gas or terrain — all routes (patrol ladder, cargo
circle, evade turn) are generated blind, and a cruiser at 0.1 px/step is above
`MAX_TOUCHDOWN_SPEED`, so it can crash into the rocks its own patrol ladder
was generated through. The senses exist; the will doesn't.

### B.1 Terrain-aware evasive headings — M
- [x] On EVADE (and on the skate re-engage), score candidate headings with the
  AI's *own* `TerrainMapper`/terrain list: does the turn put a rock between me
  and the threat bearing? Pick the heading into radar shadow, then EMCON while
  the shadow holds.
- **Why:** the occlusion rule is the sim's (nearest return wins; a body the
  antenna stands inside is skipped). A cruiser that turns *behind* a rock when
  you lock it is a new enemy class and teaches the player the rule through
  pressure instead of docs. The AI radar already traces terrain rays — the
  mapper keeps the hits in memory; only the renderer is player-only.
- **Owner:** `aiUnitController.ts` (heading scorer), terrain list handed in the
  factory wiring (`shipFactory.ts` — the scene already owns one terrain list,
  `Game.registerTerrain()`).
- **Verify:** scripted test: lock an AI in a rock field; assert its EVADE path
  crosses a rock's shadow cone relative to the threat bearing; without rocks,
  the old beam/cold behaviour.

### B.2 Gas as cover — M
- [x] Route EVADE/SKATE/INVESTIGATE via the gas edge when the threat is on the
  other side; ride inside with the radar on EMCON (echo is degraded both ways,
  but RWR hearing is one-way and gas-priced the same, so the silent ride is
  near-invisible).
- [x] Re-emerge on the far side for the follow-up shot, the way the campaign
  raiders' hand-written routes already do — but now as doctrine, so *every*
  picket/raider can do it.
- **Why:** the gas is currently only a scene prop: it degrades the AI's own
  detection and is scripted around in the campaign. Beer-Lambert is priced into
  `signalPath.ts`; the AI just needs to consult it. "The enemy hides in the
  band between attacks" is the campaign's story made mechanical.
- **Owner:** `aiUnitController.ts`, gas list from the scene (same injection as
  B.1).
- **Verify:** scripted test with a gas capsule in the way: AI under search from
  the far side routes via the band and is not tracked while inside; free play
  needs a gas theatre first (see §G.3).

### B.3 Deliberate beaming in clutter — S–M
- [x] Defensive archetype, under *search* (green RWR, not locked): steer a
  heading that keeps the threat bearing on the wingline **inside a clutter
  region** (rocks, gas, or its own chaff) — an MTI blind-speed run.
- [x] Under lock: keep the current beam/cold evade (the notch does not protect
  against STT, only search modes — the controller should know that).
- **Why:** `TO_DO.md` flags exactly this: the aspect physics is done
  (`crossSection` + `notchGain`), "the ships don't know it, so no AI beams
  deliberately". This is the answer to the player's beaming tip: they read it,
  try it, and it *works against a ship that beames back*.
- **Owner:** `aiUnitController.ts` EVADE/INVESTIGATE steer; clutter map already
  on its own `CfarDetector`.
- **Verify:** radar test style: beaming AI inside a rock field, player RWS —
  track confidence on the AI stays below confirmed for N sweeps; in clear
  space it tracks (the documented limitation, now an AI decision too).

### B.4 The ambush: "gadget up, shoot, gadget down" — M
- [x] New doctrine state for defensive ships (or Stalker archetype, §E): hold a
  line just inside the RWR horizon in **EMCON** (tracks wiped — the documented
  cost of the mode), pop the transmitter for ~2 sweeps when the player is
  inside a firing solution, form the track, fire the TWS VIM-220, back to
  EMCON and skate into gas/rock shadow.
- **Why:** the scariest ship in the game would be the one that never shows a
  lock warning: no "7", no red RWR diamond, just a 22 triangle appearing at
  250 px. Every piece of machinery exists (EMCON wipes, TWS-shot gate
  `track.age ≥ 2`, silent closure is already how a cued wingman approaches on
  the datalink). It is one state plus a timing rule.
- **Owner:** `aiUnitController.ts` (state + entry from HUNT/PATROL when
  personality = stalker), `decision_tree.md` gets the branch.
- **Verify:** scripted duel: player RWS-searching, stalker approaches; assert
  the player's RWR shows no search strobe until the TWS pop-up, and the shot
  comes with zero lock warning.

---

## C. AI: countermeasure mastery

### C.1 Jam the attacker — S
- [x] In EVADE, aim the jammer at the lock's bearing and run it (the documented
  STT-degrade path: the burst is noise in the lock's beam, so a far-out lock
  on a small hull breaks; a close strong lock burns through).
  Currently `tryJam()` is only ever called with the AI's *target* position —
  the AI never jams the ship that is locking **it**.
- **Why:** one argument change plus one call. The player's lock starts
  flickering for no obvious reason, and the AI's own jamming strobe appears on
  *your* RWR — jamming becomes symmetric, which is how it is in the sim already
  (`registerJammingStrobes`).
- **Owner:** `aiUnitController.ts` EVADE.
- **Verify:** scripted: hold an STT lock on an AI with a ready jammer; assert
  starved frames on the lock while the burst runs and none when it doesn't;
  burn-through close-in (lock holds) — same energy contest the receiver test
  already covers.

### C.2 Jammer discretion — M
- [x] Make "jam now" a doctrine choice instead of a reflex: hold the burst
  until the picture is actually needed (lock defence), not for the whole
  closure. Aggressive may keep jamming on approach (the strobe *is* its tell,
  and it wants to rewrite your sweep); defensive/ambush keep it cold.
- **Why:** a running jammer strobes on every victim's RWR (yellow diamond). The
  reflexive jammer broadcasts the approach; that is the same information the
  player gets from its own jammer, and a smart AI should weigh it.
- **Owner:** `aiUnitController.ts` (per-archetype `tryJam` policy).
- **Verify:** scripted: same approach, two archetypes; assert the defensive one
  radiates no jamming strobe before the shot.

### C.3 Chaff economy — M
- [x] **Seeker-search chaff:** the green "22" RWR strobe (VIM-220 seeker
  *searching*, not yet locked) is currently not an EVADE trigger in the
  scripted doctrine. Drop chaff on it when far (the seeker's clutter notch is
  the documented "beam and chaff" answer; `MissileRadar` already switches the
  notch in near chaff/rocks).
- [x] **Timed chaff:** drop *into* the turn, then beam/chase through the cloud
  — the burn-through physics (`decoySettings`, cloud cross-section grows with
  range) means the drop point should lead the flight path, not sit under it.
- [x] **Reserve logic:** keep one cloud for the worst case, scaled by
  personality; a lone ship out of missiles should chaff-dense and run, not
  save.
- [x] No chaff against a mere search (today's behaviour is right — keep it,
  the V0 Jev tuning already fixed the "EVADE on search" disease).
- **Owner:** `aiUnitController.ts`; constants in `radarGameSettings.ts`
  (`decoySettings`) if the burn-through reference needs per-ship scaling.
- **Verify:** scripted: incoming 220 seeker, AI with clouds → seeker lock-time
  or lock-failure differs from no-chaff control run; seeker search strobe
  triggers a cloud drop at range but not at close range (burn-through zone).

### C.4 Feint turns against STT — M
- [ ] Late in a crank, a committed cruiser breaks off with a hard turn *across*
  the player's beam and back: the tracking computer's predicted position is
  dragged, the 20°/s servo is asked for more than it has
  (`ANTENNA_SLEW_RATE_DEG_PER_SEC`), and the lock-break counter
  (`STT_LOCK_BREAK_FRAMES` 45 starved frames) starts ticking for the player.
- **Why:** the player's documented escape (beat the servo) becomes a weapon the
  AI knows it has — the sim already decides lock-break on geometry, the AI just
  has to aim at that. Pure controller choreography; no physics change.
- **Owner:** `aiUnitController.ts` CRANK/ENGAGE choreography (archetype-gated:
  Gamblers only, so the behaviour is legible, not universal).
  *The choreography is built (gambler), the box stays open: the Verify line cannot pass.
  At 6 px/s the line of sight swings 0.5 deg/s against a 20 deg/s servo. See decision_tree.md.*
- **Verify:** scripted: hold a lock on a feinting AI across a crank window;
  assert starved frames > 0 while the same AI without the feint stays locked.

---

## D. AI: the IR domain

### D.1 AI thermal discipline — S
- [x] Defensive ships drop to 2/3 or 1/3 throttle on silent approaches and
  breakouts (the plume scales with throttle, `Ship.irIntensityToward` →
  `infraredPath.irSignature`); aggressive keeps full.
- [ ] Know the IRST window is 20° off the player's nose: a cold approach that
  keeps the player's nose pointed elsewhere is cheaper than it sounds.
  *Not built (2026-11-24): the numbers refuse it. 10° round the nose at 550 px is
  97 px: 16 s at full cruise, 48 s cold. See decision_tree.md, thermal discipline.*
- **Why:** today the AI flies full cruise forever, so the player's passive
  suite is an unopposed tool. One throttle call in INVESTIGATE/SKATE.
- **Owner:** `aiUnitController.ts` (throttle is the one knob the AI barely
  uses: formation catch-up aside, it never varies speed).
- **Verify:** irTests style: a cold-approach cruiser presents < 50% of the
  hot-hull signature to a drone IRST at 300 px.

### D.2 AI gets IRST + VIM-90 — L
- [x] New loadout (archetype-gated or hull-gated: the Compact interceptor,
  §G.2), `Irst` fitted in `shipFactory.ts`, VIM-90 in `settings.ts`, doctrine
  branch: silent engagement when the target's RWR would be the problem — no
  search strobe, no lock warning, the target just dies.
- [x] The player's counters fall straight out of the sim: gas blinds IR ~4×
  faster than radar (`IR_GAS_ATTENUATION_PER_PX`), beaming/cold cuts the plume
  (§D.1, §B.3), and the VIM-90's gimbal is 45° off the nose.
- **Why:** this is the cleanest way to make the player *use* `infraredPath.ts`
  — through an enemy that uses it. The "silent hunter" is a scenario, not a
  patch (§G.3).
- **Owner:** `shipFactory.ts` (fit the head), `aiUnitController.ts` (a new
  INVESTIGATE variant + shot gate mirroring `FireControl.fireVim90`'s cues),
  `decision_tree.md`.
- **Verify:** duel vs IR hunter: no RWR strobe ever, track forms on the
  player's scope only when it paints *it*, VIM-90 locks by heat through a gas
  edge and not down the band.

---

## E. AI: difficulty and archetypes

### E.1 Pilot archetypes — M
- [x] Promote the coin-flipped personality to 3–4 visible doctrines:
  - **Hunter** — fast, aggressive; TWS shots before you hear a lock; jams on
    approach (§C.2).
  - **Stalker** — the §B.4 ambush; never locks out of reach; skates into
    gas/rock shadow; cold throttle.
  - **Gambler** — feints (§C.4), chaff-heavy, wide timing bands (§A.1);
    unreliable, sometimes spectacular.
  - **Grinder** — patient; uses the flight tactics (bracket/cover) properly,
    never wastes a round, re-engages until dry.
- [x] Scenes pick per ship; a difficulty setting shifts the *mix and reaction
  bands*, not the physics — no speed cheats, the sim stays the referee.
- **Why:** today personality does three small things (skate duration, silent
  hunt, beam-vs-cold). Archetypes are doctrine, and doctrine is where your
  project says structure lives.
- **Owner:** `aiUnitController.ts`, `settings.ts` (archetype tables), scenes.
- **Verify:** per archetype, a scripted "telling" test: given one standard
  picture, the archetypes take visibly different first actions (lock vs pop-up
  vs feint vs wait).

### E.2 Difficulty axis — S
- [x] A scene-level knob (menu, free play): reaction bands, commit range,
  chaff/jam availability, and archetype mix scale together. Rubber-band
  lightly within a session if the win-rate skews — nudge latency bands only,
  keep it invisible.
- **Owner:** `settings.ts` (bands per difficulty), `startMenu.ts` (one line).
- **Verify:** two scripted duels at the extremes; the hard AI's shots come with
  fewer player warnings and tighter timing.

### E.3 / E.4 Jev (binary calls, decision table): built, measured, removed
- [x] Both were built and measured, and neither beat the scripted doctrine, so Jev was
  removed on 2026-11-25. The measurements are in `decision_tree.md`, "Jev (removed)".

---

## F. AI: flight-level tactics

### F.1 Split under threat — M
- [x] When both members take a lock/EVADE, the wingman breaks off toward the
  nearest rock or gas edge instead of holding FORMATION (extend the REACQUIRE
  memory: last known position → nearest shadow point).
- **Why:** a flight that *diverges* when hurt is dramatically harder to track
  (two RWR diamonds, two cranks, one of them behind terrain) and is the
  defensive mirror of the bracket. The outboard-crank and reacquire machinery
  exists; this is one steer target.
- **Owner:** `flight.ts` (an order type), `aiUnitController.ts` (executing it).
- **Verify:** scripted: lock both members of a flight; assert the wing's path
  crosses a shadow/gas region or its separation grows to > N px while the
  lead's crank stays geometric.

### F.2 Deceptive PPLI (the trickster) — L, story-gated
- [x] The lead occasionally publishes an offset PPLI for a few seconds, so the
  player's scope shows *three* contacts where there are two. Limited: lead
  only, short duration, only when the flight has nothing to lose (both armed,
  the player already hunting).
- [x] Player counter that the sim already gives you: PPLI-correlated friendly
  tracks don't form weapons solutions; a ghost is exposed when no *track*
  forms on the extra position while your own echo says three.
- **Why:** a campaign beat ("the Compact has a trickster in it") and a live
  test of the correlation gate in the player's hands. The datalink
  (`flightDatalink.ts`) is the owner; the deception is a status-page lie, not a
  new channel.
- **Owner:** `flightDatalink.ts` (publishing side), scene script (when it
  happens — a story event, not a doctrine reflex).
- **Verify:** scripted: player picture shows three for the lie window, two
  after; no friendly-fire or sort confusion on the AI side (the lie stays in
  the *published* picture, the flight's own picture is untouched).

---

## G. Player experience — the feedback holes

### G.1 Missile lifecycle callouts — S
- [x] "MISSILE LOST — burnout" on silent expiry (`missileGuidance.ts` ages out
  at `burnTime` and destroys the round without a sound).
- [x] "LOCK LOST — VIM-177 BALLISTIC" the instant an STT lock breaks with a 177
  in the air — the tension moment of the flagship weapon currently announces
  nothing.
- [x] A small visual detonation at the burnout point (no damage, §G.4 is the
  damage option) so "where did it die" is readable.
- **Owner:** `audio/missileCallout.ts` (new events on `radarEventEmitter`),
  `fireControl.ts` / `missileGuidance.ts` (emit the events), clips in
  `tools/generateClips.js`.
- **Verify:** fire a 177, break the lock mid-flight → callout + ballistic
  flight; fire a 220 at max range → burnout callout at the right world point.

### G.2 Hull variety = signature variety — M
- [x] Ship the planned hostile-fighter sprite (`SPRITE_PROMPTS.md` item 2:
    "angular dart hull", ~70 px) with a *new* outline in `spriteOutlines.ts`,
    a smaller cross-section, and the phased array (§G.5). Friend and foe
    sharing one picture is a documented gap ("Today friend and foe share one
    picture").
- [x] A cargo-hull picket (Mule-class) that pops on your scope far earlier
    than the interceptor — detection range as hull geometry, the sim's own
    rule.
  *An armed hauler in Blind: `type: 'cruiser', hull: 'cargo'`.*
- **Owner:** `spriteOutlines.ts` + `tools/traceOutline.js`, `shipFactory.ts`,
    `settings.ts` (per-hull `rcsFactor` if a material multiplier is ever worth
    it — the roadmap deliberately left it out; a hull that *uses* different
    values makes the infrastructure pay off).
- **Verify:** signal-path test: new hull's detection range at each aspect vs
    the current cruiser; radarTests re-run (the seed may need re-picking, the
    documented caveat).

### G.3 Free-play theatres + scenario-as-lesson — S–M
- [x] Add terrain to free play: a rock-field theatre, a gas-band theatre
    (currently `OneOnOne`/duel have *no* gas at all, so §B has nowhere to act
    from the menu).
- [x] Each free-play slot = one sim rule weaponized:
  *Scree rebuilt and measured 2026-11-24: player at (1600, 2050), hostiles in front of
  the rock banks. The grinder beams 33-44 % of the first 40 s (0 % before the rebuild);
  a hull beaming at a rock is on the scope 6-13 % of the time at 320-450 px, against
  69-97 % at other aspects and 84-100 % when beaming in clear space. The stalker does
  not beam: AMBUSH keeps it dark.*
  *Probed 2026-11-24 with a passive player, 3 runs each, 90 s: the Door's hunter stays
  on IRST with nothing on the player's RWR, Phantom shows 3-9 mature ghosts and the
  friendly first, Blind shows the hauler first.*
  - **Blind** — no terrain, IFF on, pure tracking skill.
  - **Scree** — rock field, beaming/MTI lesson, AI that beames back (§B.3).
  - **The Door** — gas band crossing, IR hunter inside (§D.2).
  - **Phantom** — false-alarm rate dialed up; shoot a ghost and the PFR
    (§G.6) records a fratricide.
- [x] **ENTER = rematch** on every verdict, not just campaign
    (`game.ts` `outcomeHint` currently offers M/menu only for free play).
- **Why:** replay value currently ends at "menu → button". The scenarios are
    ~40-line subclasses of `Game`; the rule they teach is already verified by
    the test suite.
- **Owner:** `scenes/` (new subclasses), `startMenu.ts` (keys + blurbs),
    `game.ts` (retry).
- **Verify:** run each scenario, confirm the named lesson is the binding
    constraint (Scree: beaming works against the picket; Door: the hunter
    approaches silent; Phantom: at least one track you must *not* shoot).

### G.4 Frag warheads → optional damage — L, opt-in per scenario
- [x] The VIM-220/90 are already fragmentation warheads in `entitySettings.ts`;
    add a blast radius that *chips* instead of one-hits (or kills cargo), a
    near-miss counter, and a damaged-AI behaviour (limp to 1/3, chaff-dense,
    break contact — the archetype table in §E.1 absorbs it).
- [x] Keep one-hit-kill as the default (the sim's honesty); damage is a
    scenario flag.
- **Why:** near-miss tension and "the Mule limps home" beats (Anvil has a line
    ready) without touching the core lethality that the campaign's ROE story
    depends on.
- **Owner:** `physics/collisionRegistrar.ts` (the blast), `entities/ship.ts`
    (hull integrity), `settings.ts` (flag).
- **Verify:** test: a 220 detonation at 20 px off a cargo hull damages it; at
    100 px it doesn't; player landing rules unaffected.

### G.5 The unassigned phased array → the Compact interceptor — M
- [x] `PhasedArrayAntenna` is built and tested and flies in no ship. Assign it:
    its lock *snaps* (no 20°/s servo to out-turn), it scans at scan-loss
    (`scanLossFactor`), and it pairs with the dart hull (§G.2) and the IRST
    (§D.2).
- [x] The player's established counter (beat the servo) stops working against
    it — chaff, jamming and rocks become the counters. That is a difficulty
    *ceiling* that is already 90% built.
  *Test: a target circling at 1.5x the servo rate breaks the dish at 3.7 s; the array
  still holds at 8 s.*
- **Owner:** `shipFactory.ts` (one line, the documented wiring),
    `radarGameSettings.ts` if the array needs its own beam constants.
- **Verify:** duel test: same lock picture, mechanical vs array — the array
    holds through a turn rate the mechanical one breaks on, and holds *less*
    well at the edge of the gimbal (the scan-loss asymmetry).

### G.6 Post-flight report — M
- [x] At every verdict: time, shots fired vs targets killed, chaff and jam
    usage, "times you were heard" (count your RWR contacts from the AI side —
    trivial to log, the AI already listens to you), near-misses (with §G.4),
    and a letter grade. Persist best per level (localStorage).
- **Why:** the campaign becomes replayable *for a better report* instead of
    only for the story. The numbers all already exist on the owning modules;
    the PFR is a reader, not a new system.
- **Owner:** `scenes/campaignLevel.ts` + `game.ts` (a shared verdict panel),
    `settings.ts` (grade thresholds).
- **Verify:** scripted campaign run: the PFR numbers match the event log
    (shots fired = Fox callouts count, times-heard = RWR contacts received by
    any AI).

### G.7 HUD readouts — S (all `interfaceRenderer.ts` / `radarRenderer.ts`)
- [x] **Chaff count** next to the jammer readout (left cone edge);
    `getRemainingDecoys()` exists, nothing displays it.
- [x] **Vector length ∝ track speed** instead of the fixed 20 px; keep the
    constant length only for undesignated contacts.
- [x] **Closing-rate word** on the designated track (CLOSING / OPENING /
    STATION, reusing `GameMath.getAspect`'s aspect words where sensible).
- [x] **Own-aspect readout**: "what aspect are *you* presenting to the threat
    bearing?" — the one line the `TO_DO.md` flags ("nothing on the HUD tells
    the player which aspect they are presenting"). Turns beaming from a
    docs-page trick into a playable loop, especially against §B/§E archetypes.
- [x] **TWS keyboard binding** (today: on-screen button only, an inconsistency
    vs R/E/X).
- [x] **Controls panel line:** "turn speed follows throttle" (the
    `setAngularVelocity(turn × speed)` coupling is unexplained).
- **Verify:** each is a one-glance HUD check in the running game; the
    aspect readout cross-checked against `crossSection()` at the same pose.

### G.8 Voice and radio polish — S
- [x] **Confidence in the BRA voice:** "radar contact" (unconfirmed flicker) vs
    "track confirmed" (matured) — the new-contact calls are 30 s-throttled and
    skip today; using confidence tiers makes the false-alarm machinery
    teachable through the voice instead of fighting the throttle.
    **Owner:** `audio/radarVoice.ts`, `trackingComputer.ts` (expose the tier).
- [x] **Record the two missing GCI clips** (`gci-bogey`, `gci-friendly`):
    already stitched into the message, skipped until recorded — every
    campaign declaration currently reaches the player as HUD text only.
    **Owner:** `tools/generateClips.js` + `public/audio/`.
- [x] **Cold start on gamepad:** the startup switches are mouse-only by
    design; add D-pad/START as a fallback (Steam Deck friction point).
    **Owner:** `interfaceRenderer.ts` / `playerController.ts`.
- [x] **Receiver-video ring off by default:** the dB text + Pd 50% circles are
    always on with no legend; move it behind a DEV/engineering toggle
    (it belongs in §I, not the default HUD).
    **Owner:** `receiverVideoRenderer.ts`.
- [x] Kill the shipped-`console.info`/`console.log` chatter on voice lines and
    jamming contests (or gate behind the DEV flag).
    **Owner:** `audioPlayer.ts`, `receiverVideoRenderer.ts`.

---

## H. GCI: finish the designed thing

`gci-comms.md` is a production-ready spec that stops half-way. The dish
(`dishRadarStation.ts`, dome mode, 2000 px) is the GCI station; right now it
only hands you a picture and a speed order on C.

- [x] **H.1 Bullseye calls — M.** The doc's own "next biggest atmosphere win":
      the dish's position *is* the bullseye, the math is the existing BRA call
      re-anchored. "Flatspin, Disco, contact bullseye 045/800." An absolute
      picture to cross-check your relative one against.
- [x] **H.2 Vectoring — M.** "COMMIT, VECTOR 270 / COME LEFT 090": pick the
      heading that minimizes time-to-contact. Turns Disco from a sensor feed
      into an *air boss* — the point of the campaign's tone. The routing
      clips are on the "not yet recorded" list.
- [x] **H.3 FADED / SPIKE / THREAT calls — S–M.** "Faded, last bullseye …"
      when the dish loses a track; "SPIKE 090" when the dish holds a track and
      you are being locked (the dish can see both — it's a third sensor in the
      theatre). The threat-vocabulary clips exist on the list.
- [x] **H.4 Low-priority picture ticks — M.** A quiet "DISCO: two contacts,
      bullseye 045/800" every N seconds instead of only on request. The dish
      sees farther than you (2000 px, dome); making that continuous makes the
      dish feel like an invisible wingman. Rate-limit hard: it must never
      drown the story traffic (`radioNet.ts` ordering).
- [x] **H.5 The identity words.** `bandit`, `contact`, `faded`, `group` clips
      — the scene declares identity but the voice can't say half of it yet.

**Owner for all:** `audio/supportRadarComms.ts` (the stitched calls),
`campaignLevel.ts` (the triggers), `tools/generateClips.js` (the clips),
`docs/gci-comms.md` (the spec — update the "live interaction" section as each
lands).

---

## I. The explanatory layer: ENGINEERING MODE

The `TO_DO.md` "struggle of formulas" draft, scoped the cheap way: the sim now
computes every budget, and `receiverVideoRenderer` already draws S/N, the noise
floor, Pd 50% and the J/S contest. Make it a first-class **toggle** (DEV, or
unlocked via a PFR grade):

- [x] **I.1 A side console narrating the last N events as budgets:**
      "return 3.2 vs floor 1 × CFAR 1.875 × notch 0.34 → rejected,
      clutter-like", "lock break: 44/45 starved frames, last cause: bearing
      rate 28°/s > servo 20°/s", "J/S 0.7 → burst lost, real returns
      processed". **Owner:** `radarEventEmitter` (the Fox call already rides it)
      + log lines from `Receiver`, `TrackingComputer`, `Antenna`, `Jammer`.
- [x] **I.2 Post-mortem:** at the verdict, replay the event log for the last
      60 s — why each shot lived or died. **Owner:** the same emitter, a
      reader in the verdict panel (§G.6).
- [x] **I.3 Per-contact page:** pick a track (F), see its detection history:
      signal per sweep, confidence build-up, what the tracker decided. This is
      the "tracked contact" bullet of the TO_DO draft. **Owner:**
      `trackingComputer.ts` (keep the per-scan history on the track, bounded).

**Why:** it is the piece that makes the project what it says it is — learning
radar technology *through* a game — and it reuses the event seam the game
already has for the Fox callout. No new systems, only narration.

---

## J. Content & progression (the longer arc)

- [x] **J.1 Campaign escalation: "the Compact comes through" gets teeth — M.**
      After the campaign, the menu scenarios start spawning the phased-array
      interceptor (§G.5) and IR hunters (§D.2) — the things you survived the
      story with, now the standard opposition. The story *introduces* each
      counter; free play *practices* against it.
- [x] **J.2 A friendly AI wingman ("Escort") — L.** One more datalink link:
      player ↔ AI wing, the wing's PPLI flowing *into* the player's radar so
      your own tracks tag friendly. IFF and PPLI become player-meaningful:
      a reason to press I, and "the Mule in your track gate is not your
      target" — the campaign's IFF trap with your own wing attached. Natural
      level 4: Anvil gives you 2-3's wing, transponder dead, "don't paint him."
      **Owner:** `flightDatalink.ts` (a player-facing link; today
      "the player's radar has no datalink and behaves as before" — a deliberate
      gap, documented in `radar.md`), `shipFactory.ts`, `campaignLevel.ts`.
- [x] **J.3 Moving gas — M.** A slowly drifting band (kinematic capsule, the
      way the Lantern hulk drifts) turns the static no-go line into *weather*:
      the pickets reposition with it, "the gas is coming off the pad" becomes a
      level beat Anvil can say. **Owner:** `entities/gasCloud.ts` (drift),
      `campaignLevel.ts` (the beat), the clutter map logs with it.
- [x] **J.4 IFF as a campaign tool — S, story-gated.** The campaign keeps IFF
      off (the story: dead transponders are the plot). But an *optional* IFF
      channel could exist for levels where Anvil authorizes squawking — the
      trap (a foe inside the gate reads friendly) is already tested and would
      then be playable by the player, not only the AI. **Owner:**
      `campaignLevel.ts` (`iffAvailable()` per level), `iffInterrogator.ts`
      (nothing new — it's a switch).

---

## Suggested build order

1. **Sprint 1 (feel):** §G.1, §G.7, §G.8, §A.1, §C.1, §E.2 — the player sees
   more, the AI stops metronoming, and it jams back. All S items, all
   controller/renderer/audio.
2. **Sprint 2 (theatre):** §G.3 (rock/gas free-play + ENTER retry), §B.1,
   §B.2 — the environment becomes playable and the AI starts using it.
3. **Sprint 3 (identity):** §E.1 archetypes, §B.3 beaming, §B.4 ambush, §C.3
   chaff economy — the AI gets a personality and a plan.
4. **Sprint 4 (content):** §G.5 + §G.2 interceptor, §D.2 IR hunter, §H.1–H.4
   GCI, §G.6 PFR — new opponents, a real air boss, and a reason to replay.
5. **Sprint 5 (depth):** §A.2 player model, §F.1 split, §C.4 feints, §I
   engineering mode, §J wingman — the long arc.
6. **Was deferred, built 2026-11-24 (no tests written):** §F.2 trickster (Level 3),
   §G.4 damage (Escort only), §J.3 moving gas (Levels 2 and 3).
