---
name: radar-game-typescript
description: Use when working in this Phaser/TypeScript radar game repo — radar modes (RWS/TWS/STT/dome), tracking, missile guidance and fire control, RWR, jammer, chaff, terrain mapping, ships/asteroids/factories, AI unit behaviour, scenes and campaign levels, HUD and radar rendering, audio callouts, or refactors, builds and verification of any of these.
---

# Radar Game (Phaser 4 + TypeScript)

A space-set simulation of an airborne radar. The player flies a ship; the core
gameplay is a **high-fidelity radar, tracking and missile-control simulation**.
The user's stated goals for the project are learning software architecture,
radar technology and game-dev fundamentals — explain the radar reasoning behind
a change, not just the code.

## Never commit or push

**The user commits their own work — they want to read the diff first.** Leave
every change in the working tree and tell them what you touched. `git add`,
`git commit`, `git push`, and anything that rewrites history or moves a branch
are theirs to run: not when the work is finished, not when it is verified, not
when asked to "wrap up" or "finish the job". Reading the tree — `git status`,
`git diff`, `git log`, `git show` — is always fine, and is usually how a summary
should be assembled.

The deploy workflow builds on push to `main`, so a push is a release. One more
reason it is not yours to make.

## The one rule that overrides the others

**Structure mirrors real radar hardware, not textbook coding principles.**
When adding something, first ask *which real subsystem owns this?* — weapons go
to `fireControl.ts`, ground mapping to `terrainMapper.ts`, emission warning to
`rwr.ts`. Never create catch-all `helpers/`, `utils/` or `gameLogic` modules;
they rot into junk drawers. Classes stay sleek and readable — realism justifies
an extra module, never a bloated one.

Corollary: **the Matter body is the single source of truth for geometry.**
`Ray.nearestPartHit()` walks the body's convex parts (`Ray.getBodyPolygons()`
is only the hull); never introduce a parallel collision/detection shape next
to it.

## Map

```
src/main.ts              Phaser config, scene list, matter debug, DEV window.game hook
src/scenes/game.ts       Base scene: world, factories, player, camera, colliders,
                         per-frame radar update loop, cold-start procedure. Levels
                         SUBCLASS it and override buildTerrain() / buildScenario() /
                         briefingMessage() / requiresColdStart() / iffAvailable()
src/scenes/campaignLevel.ts  Campaign base: the shared theatre (surface/pad, dish
                         "Disco" + datalink, gas band, pickets), cold start, VID,
                         RadioNet story traffic, verdicts, ENTER next/retry
src/scenes/level1..3.ts  Mule Train (VID traffic) / Shepherd (tow a derelict,
                         raider) / Backdoor (raid through the gas). Story lines
                         live in src/audio/radioScript.json
src/scenes/blind.ts, scree.ts, theDoor.ts, phantom.ts, escort.ts
                         Free-play theatres: each one sim rule turned into a
                         lesson. Blind (pure tracking; RCS sets who is seen first)
                         / Scree (rock shadow + Doppler notch) / The Door (gas
                         eats the round trip; a silent stalker, IRST) / Phantom
                         (false alarms, ID before you shoot) / Escort (what PPLI
                         does and does not tell you; IFF on a crossing Mule)
src/scenes/oneOnOne.ts   One versus two: the player against a two-ship hostile flight
src/scenes/startMenu.ts  Menu, ScenarioKey ('duel' | 'occluded' | 'skirmish')
src/scenes/cameraRig.ts  The player's view: zoom fitted to the canvas, camera led along the
                         nose (offset PPI) so the radar cone stays on a laptop screen
src/controller/          playerController.ts (keyboard and gamepad bindings), aiUnitController.ts (intent:
                         flies the ship through the scripted doctrine, varied per
                         archetype: pilot.ts, decision_tree.md "Archetypes")
src/controller/flight.ts  Flight: a lead + wingman pair, their formation station, the
                         intra-flight datalink, the target sort and the flight tactic
                         (formation | shooterCover | bracket | feint | grinder, opened by the lead's archetype: doctrine, orders,
                         bracket geometry, shot token); the controllers ask it for
                         guidance, assignments and orders (decision_tree.md "Flights")
src/entities/            Ship/PlayerShip/Target, missiles, asteroid, decoy, exhaust,
                         gasCloud (the absorbing band), towLine (Level 2's tow),
                         starfield (the sky: scenery no sensor sees; must not draw
                         Math.random, see DEFAULT_TEST_SEED),
                         dishRadarStation, structure (static solid scenery: surface,
                         launchpad) + *Factory.ts registering scene.add.* factories
                         (flightFactory.ts: scene.add.flight, a two-ship flight with
                         its datalink wired into both radars);
                         spriteOutlines.ts = sprite silhouettes as Matter polygons,
                         traced with tools/traceOutline.js (no shape editor in Phaser).
                         Terrain = Asteroid | Structure; Game.registerTerrain() feeds the
                         one list every radar (the dish's too) is occluded by
src/radar/systems/radar.ts        The centre. Owns mode state, sweep, STT lock, delegates
src/radar/systems/fireControl.ts  Weapons: launch, guidance ticks, waypoints, seeker cones
src/radar/systems/modules/        Signal path: antenna → emitter → receiver → trackingComputer
                                  plus rwr, emitterLocator (passive ranging from crossed
                                  RWR bearings), jammer, missileRadar, missileGuidance,
                                  cfarDetector (clutter density for the MTI gate),
                                  terrainMapper, loadoutManager, iffInterrogator
                                  (IFF: question and answer are one-way physics,
                                  reply matched to a track by gate; the transponder is
                                  the ship's, Ship.iffCode from Side), flightDatalink
                                  (PPLI friend tagging of tracks and RWR emitters;
                                  the shared track picture a flight sorts and
                                  launches on remote from), irst (passive
                                  infrared search and track, its own radar
                                  mode 'irst': transmitter silent, narrow
                                  window off the nose, bearing-only contacts,
                                  E locks),
                                  irSeeker (the VIM-90's heat seeker)
src/radar/systems/game/           radarEventEmitter ('missile-fired' for the Fox call)
src/radar/data/                   track.ts, radarReturn.ts, types.ts (Entity, RadarHost, Mode),
                                  signalPath.ts (the energy budget every sensor asks),
                                  infraredPath.ts (the passive IR budget: hull
                                  signature by aspect/throttle, range², gas),
                                  radarGameSettings.ts (all radar constants)
src/radar/renderer/               radarRenderer (scope marks), interfaceRenderer (HUD),
                                  terrainRenderer (ground map), receiverVideoRenderer (raw
                                  echo/jamming power ring around the ship)
src/physics/                      ray.ts (raycast against Matter vertices), bodyShape.ts (fit a
                                  body to a traced outline), landing.ts (touchdown rules:
                                  slow + tail-first on ground = landed, else crash), collisionRegistrar
src/math/, src/types/             Maths helpers, shared Vector2
src/settings.ts                   Non-radar gameplay constants (world, ship, camera, loadouts)
src/audio/                        audioPlayer, radarVoice (BRA callouts), missileCallout (Fox), startup, supportRadarComms,
                                  radioNet + radioScript.json (campaign story traffic, subtitled)
public/                           Sprites; audio in public/audio
desktop/                          Electron wrapper around dist/ (main.cjs). Its own package,
                                  workspace and lockfile, so the web deploy never installs it
docs/                             radar.md, player.md, GCI.md, gci-comms.md, video-scripts.md, SPRITE_PROMPTS.md
                                  (art prompts, and what a new hull changes on the radar)
TO_DO.md, decision_tree.md, cowork.md   Roadmap, AI behaviour spec, design intent
```

## Signal path — how a detection actually happens

`Radar.update()` runs per ship per frame, from `Game.update()`:

1. `Antenna.update(mode, shipDirection)` advances the beam and reports
   `sweepComplete`. Azimuth is per-mode (RWS 60°, TWS 45°, STT `STT_BEAM_DEG`,
   dome 360°).
2. `Emitter.sendPulse()` produces the pulse line for this frame. It is traced
   to `illuminationRangePx()` (~1.7x the rated range), **not** to the rated
   range — see the range note below.
3. Raycast: `nearestHit()` for ships and separately for terrain, returning the
   hit point and the hull's cross-section. Rays test the body's true polygon
   (`Ray.nearestPartHit`), and a body the antenna stands inside is skipped —
   the player parked on the pad, the dish inside its own tower. **The nearer
   return wins** — terrain shadows ships and is handed to `TerrainMapper`; a
   nearer ship return masks terrain behind it.
4. Interference (`Radar.reflectorsAlong`): chaff is a semi-transparent
   volume, not a wall. A ray crossing a cloud brings back one echo per range
   cell (`chaffCellCrossSection`, brighter the further out it is seen) *and*
   carries on to the hull behind it at `ONE_WAY_TRANSMISSION`²; the cloud is
   also logged as clutter. Which echo the radar believes is settled by energy:
   in STT the range gate (`STT_RANGE_GATE_PX`) and the tracker's energy gate
   follow the louder one, so chaff walks a distant lock off the hull and
   burns through close in. Gas is priced into the hit's energy
   (one-way `gasTransmission`; `returnSignal` doubles it). Every hit carries its `radialSpeed`; where the
   clutter map holds clutter the search modes' Doppler notch
   (`CfarDetector.notchGain`) takes a beaming hull down with the clutter.
   An enemy `Jammer` covering us rewrites the whole
   sweep into a coherent false track at `sweepComplete`
   (`Receiver.createFakeHits`).
5. `Receiver.processHits()` weighs each hit's signal (through the receiver's
   STC ramp, `stcRangePx`, so the radar's own chaff cannot swamp it) against
   the receiver's noise floor and yields the returns that cleared it.
6. `TrackingComputer.update(returns, ownerPos, maxMissedScans, maxTracks)`
   forms/ages tracks. RWS is uncapped; TWS caps at `MAX_TWS_TRACKS`.
7. Anything the beam touches *and can hear it* gets an RWR contact via
   `illuminateRwr()` — green for search, red + lock event for STT. Hearing is
   one-way, so it reaches much further than a return does.
8. `updateIff()` (after the sweep, before the shared picture is published): old
   IFF answers age out; an AI radar interrogates its matured tracks
   (`IffInterrogator`), the player does it with the I key. `Game.iffAvailable()`
   switches it off (campaign). AI fire control gets no friendly-reply
   track; the player's trigger is not gated.
9. Renderers draw; `FireControl.update()` runs missiles every frame regardless
   of mode.

Modes: RWS and TWS share the pipeline (azimuth + track cap + VIM-220 firing
differ) and preserve tracks when switching. Entering STT keeps only the highest
confidence track; leaving STT clears everything and re-acquires. STT breaks on
`STT_LOCK_BREAK_FRAMES` starved frames or when the target leaves the RWS cone.

`Radar` is host-agnostic: anything satisfying `RadarHost` (id + getPosition +
getDirection) drives it — ships and the fixed `DishRadarStation` (dome mode).
Only the player's radar gets renderers; AI and dome radars track silently.

### Range is two different things — don't conflate them

**An RWR warning from outside the 700 px ring is correct behaviour.** The ring
only limits what is shown, to cut down the chance of an older signal (a late
echo from an earlier pulse) being turned into a track; it is not where energy
stops. The target hears the pulse one-way even when the echo is too weak to
make it back and no track forms.

`RADAR_DEFAULT_RANGE_PX` (700) is the **display** range: the cone, ring and
contacts the interface draws, and the range the energy budget is quoted at. It
is not where the pulse stops. What the radar can actually do is settled by
energy in `radar/data/signalPath.ts`: `returnSignal` falls with range⁴ and
scales with the hull's presented cross-section; `emissionSignal` falls with
range² because a listener only has to hear the pulse. A signal ratio of 1 is the
noise floor, and `detectionProbability` fades in above it. So a big hull is
tracked past the ring, a small one fades before it, and an RWR is warned from
well beyond either.

The ring **is** a hard limit on weapons: fire control is handed only
`Radar.displayedTracks()` / `displayedSttTrack()`, so an undisplayed track
cannot be locked, shot at or guided onto — by the AI as much as by the player.
The one exception is **launch on remote**: a flight wingman may fire a VIM-220 on
a track its lead sent over the datalink (`Radar.shootOnRemote()`, a named path
through `FireControl.shootOnRemote()`; `displayedTracks()` is not widened). The
ring still binds, and it is the *shooter's*: the remote track must lie within
`RADAR_DEFAULT_RANGE_PX` of the wing, and mid-course updates for that missile
come from the link only while the track is inside that ring and the lead still
holds it. When touching detection, put the physics in `signalPath.ts` and keep the ring a
display-and-weapons concern.

## Larger requests: split up and delegate

When a prompt has several independent parts (e.g. several systems, scenes or HUD elements):

1. **Split**: read the code first, then break the request into small, clearly bounded subtasks and list them briefly
2. **Build the shared parts yourself first**: shared types, interfaces, config/constants – so parallel agents don't
   touch the same files or invent their own contracts
3. **Delegate**: hand each well-bounded subtask to a subagent with `model: 'sonnet'` (Sonnet 5.5), independent ones
   in parallel. The brief is self-contained: goal, files, reference code, the relevant sections of this file (load
   the `radar-game-typescript` skill), what **not** to touch, how to verify (see "Verification"), no commit.
   Agents writing in parallel only on separate files, otherwise `isolation: 'worktree'`
4. **Merge and verify**: review the results yourself (signal-path rule, conventions, duplication), then run the
   checks from "Verification"; the report says what the agents did

Keep for yourself: planning, architecture and radar-modelling decisions, the radar reasoning the owner wants
explained, questions to the owner, tightly coupled changes. Do small tasks directly – delegating only pays off when
briefing the agent is cheaper than doing the work.

## Conventions

- OOP, class-per-subsystem, constructor takes a params object. Ship-like
  entities extend `Phaser.Physics.Matter.Sprite`.
- Entities are created through registered factories (`scene.add.playerShip(...)`,
  `.target(...)`, `.asteroid(...)`, `.structure(...)`, missiles), registered in
  `Game.create()`. Wiring (radar attach, renderers, controller, no-collide
  group) belongs in the factory, not the entity constructor.
- **Terrain and contact.** Everything solid goes through `Game.registerTerrain()`
  (occlusion, ground map, fade); `registerFadeGroup()` ties pieces that show
  and hide together (pad + surface, rock + dish). A `Structure` is an
  `obstacle` (tower: ships and missiles crash into it) or ground (sensor body:
  reports contact, never pushes). What a contact means is decided by
  `physics/landing.ts` from `landingSettings` in `settings.ts`: fast = crash
  on anything; slow on an obstacle = stop; slow **and tail-first** on ground =
  landed (`Game.onPlayerLanded()`), else crash. Only the player lands by hand —
  AI cargo sets down by `CampaignLevel.landShip()`. A sprite-shaped body comes
  from `tools/traceOutline.js` → `spriteOutlines.ts` → `fitBodyToOutline()`.
- **Constants**: radar/weapon/simulation values go in
  `src/radar/data/radarGameSettings.ts`, grouped under a `// ── section ──`
  header naming the owning module, with a comment explaining the physical
  meaning and unit (`_PX`, `_DEG`, `_MS`, `_FRAMES`, `_PROB`). Non-radar
  gameplay values go in `src/settings.ts`. One-off scene placements stay in the
  scene.
- Angles in **degrees** in game/entity code; use `Phaser.Math.DegToRad` /
  `RadToDeg` / `Angle.WrapDegrees` at the boundaries. Distances in world px;
  prefer `Distance.Squared` for comparisons.
- **Time.** The radars, the tracker and the AI run on fixed 60 Hz simulation
  ticks (`SIM_STEP_MS`, `Game.update()`), so every `_FRAMES` constant and every
  per-call step (antenna sweep, AI turn rate) means the same on a 60 Hz and a
  144 Hz display. A scene that steps a radar of its own steps it `this.simTicks`
  times with `SIM_STEP_MS`. Anything drawn per tick is redrawn per tick; the
  shared graphics is cleared only on a frame that runs one.
- No global state — state lives on the owning scene, entity, controller or
  radar module. `window.game` is the only exception and is DEV-only.
- Per-frame vector marks are drawn into the shared
  `Phaser.GameObjects.Graphics` cleared each frame in `Game.update()`; persistent
  sprites/text are separate objects with explicit `destroy()`.
- Guard destroyed entities: check `entity.active && entity.body` before reading
  position — a destroyed Matter sprite loses `body`.
- Controllers own their input: register in the constructor, mirror every
  handler in `destroy()`/`shutdown`. Keep AI *intent* in `AiUnitController`
  (see `decision_tree.md` for patrol/crank/skate semantics), radar detail in
  the radar modules.
- Comments explain the radar/physics reasoning ("chaff between the antenna and
  the target can swallow the return"), not the syntax. Match that density.
- Open work is tracked in `TO_DO.md`. Don't silently rewrite any
  `HACK:`/`TODO:` markers in the source as drive-bys.

## Verification

Package manager is **pnpm**; the deploy workflow builds
on push to `main`, so a broken build ships. A test scene is in `src/scenes/testScene.ts` and a test suite in `src/tests/radarTests.ts`
(signal path), `src/tests/pilotTests.ts` (AI doctrine and archetypes), `src/tests/doctrineTests.ts` (RWR response, track work, flight plans by archetype), `src/tests/iffTests.ts` (IFF), `src/tests/flightTests.ts` (formation, PPLI friend tagging, shared picture, sort, launch on remote, tactics; all scripted), `src/tests/gamepadTests.ts` (pad bindings, through a fake `navigator.getGamepads`), `src/tests/irTests.ts` (IR signature, IRST, VIM-90);
`window.runRadarTests(seed?, nameRegex?)` runs them all.

```bash
npx tsc --noEmit
pnpm lint          # eslint ., flat config in eslint.config.js
pnpm build         # when TypeScript or the bundle changed
pnpm desktop:build # when desktop/ changed: AppImage in desktop/release/
```

The build's chunk-size warning is pre-existing. Lint is clean as of
2026-09-09 — treat any eslint error as a regression. A lint-only cleanup that
drops a parameter can still break `tsc` at the callers, so run both.

**Do not bump `typescript` past 6.x.** Every `@typescript-eslint` package
hard-throws on TypeScript 7 (upstream issue #10940), so a bump silently costs
the project all TypeScript linting — the build works either way, which is what
makes it easy to miss. `eslint.config.js` wires the parser and plugin up
directly rather than through the `typescript-eslint` wrapper.

For behavioural changes, drive the running game rather than asking the user to
click: the preview server is pinned to port **5199** in `.claude/launch.json`
(the user runs their own on 5173). See
[references/dev-automation.md](.claude/skills/radar-game-typescript/references/dev-automation.md) for the
`window.game` stepping recipes — the preview tab is backgrounded, so the clock
must be advanced manually and verification is by state, not screenshot.
