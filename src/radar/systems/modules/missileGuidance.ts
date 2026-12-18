import { MIN_GUIDED_SPEED } from '../../data/missileMotor';
import type { ChaffCloud } from '../../../entities/decoy';
import Phaser from 'phaser';
import type { GasVolume, Terrain } from '../../data/types';
import { Missile, SARHMissile, ActiveRadarMissile, InfraredMissile } from '../../../entities/missiles';
import type { IrSource } from '../../data/infraredPath';
import { Track } from '../../data/track';
import type { GuidanceTarget } from './missileRadar';
import type { FlightDatalink } from './flightDatalink';
import { profileStart, profileStop } from '../../../performance/profiler';
import {
  MISSILE_BOOST_PHASE_MAX_AGE,
  IR_PN_NAVIGATION_CONSTANT,
  LINK_TRACK_CORRELATION_PX,
  VIM220_WAYPOINT_REACHED_DISTANCE_PX,
} from '../../data/radarGameSettings';

export type { GuidanceTarget };

// Context supplied each frame so the guidance can resolve every missile's
// current guidance source: the STT lock (SARH), the maintained tracks (VIM-220
// mid-course), and the live entities the VIM-220's own seeker can illuminate at
// terminal. No missile is handed a target's true state — a SARH missile sees
// only what the illuminating radar measures, and an ARH missile only what its
// own seeker finds in its beam.
export type GuidanceContext = {
  sttTrack: Track | null;
  tracks: Track[];
  // Tracks a flight mate holds, on the datalink and inside the shooter's ring.
  // Guides only the VIM-220s launched on remote (see ActiveRadarMissile.
  // targetViaLink); a separate list so the ordinary tracks stay the only
  // thing an ordinary shot can be guided onto.
  remoteTracks: Track[];
  targets: GuidanceTarget[];
  // Every hot hull but the launcher's, for the VIM-90's heat seeker. Chaff is
  // not in it: chaff is a radar reflector and has no heat to offer.
  irSources: IrSource[];
  decoyCircles: ChaffCloud[];
  // Gas clouds in the world. A seeker is a radar like any other: the medium
  // costs it energy, so a missile fired into a cloud goes in half blind.
  gasVolumes: GasVolume[];
  // Solid terrain, the same occluder list every radar in the scene is shadowed
  // by: a rock between the seeker and a hull stops the echo.
  terrain: Terrain[];
  // The launching radar's flight net, if it has one: the uplink over which a
  // VIM-220 is handed the flight's PPLI (see guideActiveRadar).
  datalink: FlightDatalink | null;
  // Scene clock (scene.time.now) — timestamps the seeker's RWR illumination.
  now: number;
};

// Missile guidance module — mirrors the real-world seeker/autopilot unit.
//
// VIM-177 (SARH): the missile homes on reflected energy from the launching
// ship's radar continuously illuminating the STT track. If the ship breaks
// lock the missile loses guidance and flies ballistic.
//
// VIM-220 (ARH): ship uplinks an intercept heading derived from its TWS track
// until the missile closes to activation range, when its own radar (MissileRadar)
// comes online — searching (RWS) then locking and tracking (STT) a target it
// finds, after which it guides itself.
//
// VIM-90 (IR): its own heat seeker, from the rail on. Proportional navigation
// on the line-of-sight rate the seeker measures — the only guidance law here
// that needs nothing but an angle (see guideInfrared).
//
// Boost phase (age < 2): hold launch heading off the rail before steering.

export class MissileGuidance {

  // Report expiration once, including detached rounds.
  update(missiles: Missile[], delta: number, ctx: GuidanceContext, onBurnout?: (missile: Missile) => void): Missile[] {
    profileStart('missileGuidance_update');
    const seconds = delta / 1000;
    const live = missiles.filter(m => {
      if (!m.active) return false;
      if (seconds <= 0) return true;
      const dt = Math.min(seconds, Math.max(0, m.lifetime - m.missileAge));
      if (dt > 0) {
        const turn = this.steer(m, dt * 1000, ctx);
        m.motor.advance(dt, turn, m.missileTurnSpeed * dt);
        m.setVelocity(m.direction.x * m.missileSpeed, m.direction.y * m.missileSpeed);
        m.missileAge += dt;
        if (Math.abs(m.missileAge - MISSILE_BOOST_PHASE_MAX_AGE) < 1e-9) {
          m.missileAge = MISSILE_BOOST_PHASE_MAX_AGE;
        }
      }
      if (m.missileAge + 1e-9 >= m.lifetime) m.missileAge = m.lifetime;
      else if (m.motor.speed > MIN_GUIDED_SPEED) return true;
      onBurnout?.(m);
      m.destroy();
      return false;
    });
    profileStop('missileGuidance_update');
    return live;
  }

  // Return the actual heading change after steering limits, in degrees.
  private steer(missile: Missile, delta: number, ctx: GuidanceContext): number {
    if (missile instanceof InfraredMissile) {
      profileStart('missileGuidance_infrared');
      const turn = this.guideInfrared(missile, delta, ctx);
      profileStop('missileGuidance_infrared');
      return turn;
    }

    const { x: currentDirX, y: currentDirY } = missile.direction;
    if (missile.missileAge < MISSILE_BOOST_PHASE_MAX_AGE) return 0;

    // Phase 2 — steer toward intercept.
    profileStart('missileGuidance_missileType');
    const dir = missile instanceof ActiveRadarMissile
      ? this.guideActiveRadar(missile, delta, ctx)
      : this.guideSarh(missile as SARHMissile, ctx);
    profileStop('missileGuidance_missileType');

    // No guidance source → missile flies ballistic (holds last heading).
    if (!dir) return 0;

    // Bound the change in heading, including for a waypoint directly aft.
    const heading = Math.atan2(currentDirY, currentDirX);
    const error = Phaser.Math.Angle.Wrap(Math.atan2(dir.y, dir.x) - heading);
    const limit = Phaser.Math.DegToRad(missile.missileTurnSpeed) * delta / 1000;
    const turn = Phaser.Math.Clamp(error, -limit, limit);
    missile.updateHeading(Math.cos(heading + turn), Math.sin(heading + turn));
    return Phaser.Math.RadToDeg(turn);
  }

  // VIM-90 proportional navigation: turn N times as fast as the line of sight
  // to the source turns. If the bearing to the target holds still, the two
  // are on a collision course and the missile flies straight; if it drifts,
  // the missile turns into the drift faster than the drift, which leads a
  // crossing target without ever knowing its range or speed — the reason PN
  // is the IR missile's law. The airframe's turn limit caps the command; a
  // target that out-turns it walks out of the seeker's gimbal. The seeker
  // tracks through the boost; the airframe only starts manoeuvring after it.
  private guideInfrared(missile: InfraredMissile, delta: number, ctx: GuidanceContext): number {
    const headingDeg = Phaser.Math.RadToDeg(Math.atan2(missile.direction.y, missile.direction.x));
    const los = missile.seeker.update(
      { x: missile.x, y: missile.y }, headingDeg, delta, ctx.irSources, ctx.gasVolumes, ctx.terrain,
    );
    const previous = missile.lastLosDeg;
    missile.lastLosDeg = los;

    let turnDeg = 0;
    if (los !== null && previous !== null && missile.missileAge >= MISSILE_BOOST_PHASE_MAX_AGE) {
      const maxTurn = missile.missileTurnSpeed * (delta / 1000);
      turnDeg = Phaser.Math.Clamp(
        IR_PN_NAVIGATION_CONSTANT * Phaser.Math.Angle.WrapDegrees(los - previous), -maxTurn, maxTurn,
      );
    }
    const rad = Phaser.Math.DegToRad(headingDeg + turnDeg);
    missile.updateHeading(Math.cos(rad), Math.sin(rad));
    return turnDeg;
  }

  // SARH (VIM-177): homes on energy the launching ship reflects off the target,
  // so its only guidance source is that ship's STT track — the filtered
  // estimate, lag and all. Break the lock and the missile goes ballistic.
  //
  // An STT track is refreshed every frame, so its smoothed velocity is already
  // in per-frame pixels — the same units as the missile's speed — and the
  // intercept can be led rather than chased. The lead is only as good as the
  // track: while the estimate is coasting through a dropout, the missile flies
  // the coast.
  private guideSarh(missile: SARHMissile, ctx: GuidanceContext): { x: number; y: number } | null {
    const track = ctx.sttTrack;
    if (!track || track.id !== missile.targetId) return null;

    const from = { x: missile.x, y: missile.y };
    return this.interceptVector(
      from,
      track.pos,
      track.dir,
      track.speed,
      missile.missileSpeed,
    ) ?? this.pursue(from, track.pos);
  }

  // ARH (VIM-220) guidance, in priority order:
  //   1. If a waypoint route is set and WP1 not yet reached, fly to WP1 with the
  //      seeker still off.
  //   2. Activate the onboard radar once within activation range of the assigned
  //      target (or once past the first waypoint).
  //   3. With the seeker live, let the missile radar search (RWS) and track
  //      (STT); home on whatever it locks. If it is active but searching, keep
  //      flying the commanded heading (WP2 leg, else the assigned track).
  //   4. Otherwise fly the assigned TWS track (mid-course) by pure pursuit, or
  //      the last position it was given once the track is gone.
  private guideActiveRadar(missile: ActiveRadarMissile, delta: number, ctx: GuidanceContext): { x: number; y: number } | null {
    const from = { x: missile.x, y: missile.y };

    // 1. Fly to the first waypoint (seeker stays off until it is reached).
    const toFirst = this.flyToFirstWaypoint(missile);
    if (toFirst) return toFirst;

    // Assigned mid-course track handed over by the launching ship.
    const track = this.assignedTrack(missile, ctx);

    // 2. Activate the seeker by proximity to the assigned target, or once the
    //    missile has passed its first waypoint.
    if (!missile.missileRadar.isActive()) {
      const reachedWaypoint = missile.waypointRoute?.reachedFirst ?? false;
      const nearTarget = track !== null &&
        Phaser.Math.Distance.Between(from.x, from.y, track.pos.x, track.pos.y)
          <= missile.activeRadarActivationRange;
      if (reachedWaypoint || nearTarget) missile.missileRadar.activate();
    }

    // 3. Seeker live: run its RWS→STT loop and home on the locked target.
    if (missile.missileRadar.isActive()) {
      // Uplink: while the launching ship lives and is on the net, it refreshes
      // the seeker's friend picture every frame. If it is destroyed nothing
      // does, and the copy ages out (PPLI_STALE_MS) - then the seeker has no
      // idea who is a friend.
      const launcher = missile.owner;
      if (ctx.datalink && launcher && launcher.active && launcher.body) {
        missile.missileRadar.setFriendPicture(ctx.datalink.wingmen(launcher.id, ctx.now));
      }
      const headingDeg = Phaser.Math.RadToDeg(Math.atan2(missile.direction.y, missile.direction.x));
      missile.missileRadar.update(
        from, headingDeg, delta, ctx.targets, ctx.decoyCircles, ctx.gasVolumes, ctx.terrain, ctx.now,
      );
      // Use only the seeker's filtered picture, including its short coast
      // through a dropout. The route or uplink resumes once lock is lost.
      const estimate = missile.missileRadar.getEstimate();
      if (estimate) {
        const { position, velocity } = estimate;
        return this.interceptVector(
          from, position, Phaser.Math.RadToDeg(Math.atan2(velocity.y, velocity.x)),
          Math.hypot(velocity.x, velocity.y), missile.missileSpeed,
        ) ?? this.pursue(from, position);
      }
      // Active but still searching: keep flying the commanded heading.
      const route = missile.waypointRoute;
      if (route?.reachedFirst) return this.pursue(route.first, route.directionPoint);
      if (track) return this.pursue(from, track.pos);
      return null;
    }

    // 4. Mid-course on the assigned track. Track velocity is in px-per-scan
    // (not physics units), so pure pursuit, not a lead intercept.
    if (track) {
      return this.pursue(from, track.pos);
    }
    return null;
  }

  // The track a VIM-220 is being steered onto this frame.
  //
  // While the launcher holds the track (or the link reports it) the missile is
  // updated from it. When the updates stop - the launcher went to EMCON, turned
  // its cone away, was shot down - the round does not know its target is lost,
  // only that the uplink is quiet: it flies on to the last position it was given
  // and its seeker comes up there, searching ahead. Arriving with nothing locked
  // it keeps its heading, rather than circling an empty point.
  //
  // A launch on remote is matched by the flight mate's track number. That number
  // is not a lasting identity: the mate's radar renumbers when it leaves and
  // re-enters STT (a VIM-177 lock collapses its picture to the one track) or
  // drops and re-forms the track. So when the number is gone the missile
  // re-associates, once, with the link track nearest where the target last was -
  // the same distance gate the flight uses to say two reports are one target -
  // and takes its new number.
  private assignedTrack(missile: ActiveRadarMissile, ctx: GuidanceContext): Track | null {
    if (missile.targetId === undefined) return null;

    const source = missile.targetViaLink ? ctx.remoteTracks : ctx.tracks;
    let track = source.find(t => t.id === missile.targetId) ?? null;
    if (!track && missile.targetViaLink && missile.aimPos && !missile.linkRebound) {
      const aim = missile.aimPos;
      let nearestPx = LINK_TRACK_CORRELATION_PX;
      for (const candidate of source) {
        const px = Phaser.Math.Distance.Between(candidate.pos.x, candidate.pos.y, aim.x, aim.y);
        if (px <= nearestPx) { track = candidate; nearestPx = px; }
      }
      if (track) {
        missile.targetId = track.id;
        missile.linkRebound = true;
      }
    }
    if (track) {
      missile.aimPos = { x: track.pos.x, y: track.pos.y };
      return track;
    }
    // No updates: a stand-in track at the last position, nothing more.
    const aim = missile.aimPos;
    if (!aim) return null;
    if (missile.missileRadar.isActive()
      && Phaser.Math.Distance.Between(missile.x, missile.y, aim.x, aim.y) <= VIM220_WAYPOINT_REACHED_DISTANCE_PX) {
      missile.aimPos = undefined;
      return null;
    }
    return { id: missile.targetId, pos: { ...aim }, dist: 0, dir: 0, speed: 0, age: 0, lastUpdate: 0, confidence: 0, history: [] };
  }

  // Fly to the route's first waypoint. Flips `reachedFirst` on arrival (which
  // triggers seeker activation) and then returns null so the search logic takes
  // over. Returns null if there is no route or WP1 is already behind us.
  private flyToFirstWaypoint(missile: ActiveRadarMissile): { x: number; y: number } | null {
    const route = missile.waypointRoute;
    if (!route || route.reachedFirst) return null;

    const from = { x: missile.x, y: missile.y };
    const distance = Phaser.Math.Distance.Between(from.x, from.y, route.first.x, route.first.y);
    if (distance > VIM220_WAYPOINT_REACHED_DISTANCE_PX) return this.pursue(from, route.first);

    route.reachedFirst = true;
    return null;
  }

  // Pure pursuit: a normalised vector pointing straight at the target's current
  // position (no lead). Always returns a heading as long as there is separation.
  private pursue(from: { x: number; y: number }, to: { x: number; y: number }): { x: number; y: number } | null {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const mag = Math.sqrt(dx * dx + dy * dy);
    return mag > 0 ? { x: dx / mag, y: dy / mag } : null;
  }

  // Proportional Navigation intercept using quadratic time-of-flight solution.
  // Returns a normalised direction vector from `from` to the predicted intercept
  // point, or null if no real solution exists (e.g. target faster than missile).
  interceptVector(
    from: { x: number; y: number },
    targetPos: { x: number; y: number },
    targetDirDeg: number,
    targetSpeed: number,
    missileSpeed: number,
  ): { x: number; y: number } | null {
    const rad = Phaser.Math.DegToRad(targetDirDeg);
    const tv = { x: Math.cos(rad) * targetSpeed, y: Math.sin(rad) * targetSpeed };
    const rel = { x: targetPos.x - from.x, y: targetPos.y - from.y };

    // |rel + tv*t|² = (missileSpeed * t)²
    const a = tv.x * tv.x + tv.y * tv.y - missileSpeed * missileSpeed;
    const b = 2 * (rel.x * tv.x + rel.y * tv.y);
    const c = rel.x * rel.x + rel.y * rel.y;

    let t: number;
    if (Math.abs(a) < 1e-6) {
      if (Math.abs(b) < 1e-6) return null;
      t = -c / b;
    } else {
      const disc = b * b - 4 * a * c;
      if (disc < 0) return null;
      const t1 = (-b + Math.sqrt(disc)) / (2 * a);
      const t2 = (-b - Math.sqrt(disc)) / (2 * a);
      const pos = [t1, t2].filter(x => x > 0);
      if (pos.length === 0) return null;
      t = Math.min(...pos);
    }

    const ix = targetPos.x + tv.x * t - from.x;
    const iy = targetPos.y + tv.y * t - from.y;
    const mag = Math.sqrt(ix * ix + iy * iy);
    return mag > 0 ? { x: ix / mag, y: iy / mag } : null;
  }
}
