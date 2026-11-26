// Who sits in an AI cockpit: the doctrine a scene hands a ship, and how hard
// the whole opposition is. Both shift decisions and reaction times only -
// never speed, sensors or weapons: the simulation stays the referee.

// hunter   fast and loud: shoots from TWS before a lock is heard, jams on the approach
// stalker  the ambush: listens on patrol, waits dark in cover for one shot, skates into shadow
// gambler  feints, spends chaff freely, jams on the approach, reacts in wide and uneven bands
// grinder  patient: flight tactics, never wastes a round, re-engages until dry
export type Archetype = 'hunter' | 'stalker' | 'gambler' | 'grinder';

export type Difficulty = 'rookie' | 'regular' | 'veteran';

// What a pilot does with a radar it hears but does not hold (bearingHunt.ts;
// 'ambush' is ambush.ts).
export type RwrResponse = 'chase' | 'cross' | 'hold' | 'ambush';

// How a lone pilot works a track it holds outside its weapon's reach:
//   press  straight in on a collision course, full throttle: shoot first
//   flank  comes in with the contact on the edge of its scope, from the side
//   stalk  with cover at hand goes dark into it and lets the track come; none, it closes
//   hold   lets a closing contact come, and stays near the edge of its reach
export type TrackWork = 'press' | 'flank' | 'stalk' | 'hold';
