# Campaign pilot trials

Run the development server and open a fresh game tab. The browser console can run a single mission or the full grid.

```js
const { flyCampaign } = await import('/tools/campaignPilot.js')
await flyCampaign({ seeds: [55, 91], levels: [3], difficulties: ['rookie', 'regular'] })
```

The default run flies each mission separately on all three difficulties with seed 55. Each flight replaces the active scene. The pilot runs startup without waiting for voice playback, steps physics at 60 Hz and makes decisions at 10 Hz. It stops at a verdict or 900 simulated seconds. The runner suppresses score writes and returns to the menu.

The pilot knows objective positions and can follow a hostile's true position after identification or declaration. It needs a radar cue and a launch solution to shoot. It can use chaff and jamming but does not fly a skilled human's defensive maneuvers. Seeds control layout and random draws. Pilot timing also depends on entity IDs and run order, so repeated layouts can have different outcomes.

## Observations

- Mule Train finished on Rookie, Regular and Veteran in 379, 330 and 302 seconds, respectively. All three ships were identified in each flight. Kept the convoy speeds.
- In Shepherd the pilot connected the tow at 334 seconds. On Regular it lost Lantern after a late VIM-177 shot. A later flight with earlier targeting and an active-radar shot completed the rescue. Kept the tow timer and raider schedule. The test pilot has an advantage finding Lantern and is vulnerable when turning back toward a threat while towing.
- In Backdoor, seed 55, the baseline Rookie pilot destroyed both raiders but timed out after 900 seconds. The Mule repeatedly turned away at the southern border. Routed traffic now starts its final glide within 300 px of its assigned spot. The automated checks also cover losing both raiders before touchdown and reading a splash position after ship destruction.

## Backdoor trials

| Configuration | Seed 55 | Seed 91 |
| --- | --- | --- |
| Rookie with a grinder leading and 85 s between launches | Won at 347 s, two VIM-220s | Won at 325 s, two VIM-220s |
| Regular with a VIM-220-only lead and 55 s between launches | Lost at 245 s, one shot | Lost at 246 s, one shot |
| Regular with a VIM-177-only lead and 55 s between launches | Won at 301 s, two shots | Lost at 253 s, one raider down |

Kept the Rookie grinder and the Regular VIM-177 lead. The latter must maintain illumination, so a lock warning gives the player a defensive cue. The second ship keeps its mixed weapons. Veteran retains its original 22 s stagger and both mixed loadouts. These are small exploratory trials. A comparison that delayed the whole encounter still produced two Regular losses, so the Mule continues to enter 20 seconds after takeoff.

## Regular replay against the saved changes

Seed 55, flown in the order shown. Elapsed time includes startup. Contact duration runs from the first declared hostile to the verdict, including any remaining escort time.

| Mission | Result | Elapsed | Contact duration | Player shots |
| --- | --- | ---: | ---: | --- |
| Backdoor | Player lost | 253 s | 67 s | One VIM-220 at 342 px |
| Shepherd | Lantern home | 679 s | 289 s | One VIM-220 at 499 px |
| Mule Train | All three identified | 330 s | — | None |

The repeat loss in Backdoor shows why the exploratory results should not be used to predict human completion rates.
