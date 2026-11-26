import Phaser from 'phaser';
import { PlayerShip } from '../entities/ship';
import { Track } from '../radar/data/track';
import { AudioPlayer } from './audioPlayer';
import { GameMath } from '../math';

// Clip keys for the spoken digits 0–9 (files zero.mp3 … nine.mp3).
const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

// Range is spoken as one rounded clip (files 100.mp3 … 1000.mp3): the measured
// px range is snapped to the nearest step and clamped to the available buckets.
const RANGE_STEP_PX = 100;
const RANGE_MIN_PX = 100;
const RANGE_MAX_PX = 1000;

// Only announce once a track has matured past this many scans, so it has gained
// confidence (and a stable velocity for the aspect call) before being read out.
const CONTACT_MIN_AGE = 2;

// Confidence tiers (Track.confidence rises each scan the hull is re-detected
// and decays on a miss): below this the track is a young or flickering one -
// "radar contact", possibly a false alarm; at or above it the tracker
// believes it - "track confirmed". Saying both makes the false-alarm
// machinery audible instead of hiding it behind the one-call throttle.
const CONTACT_CONFIRMED_CONFIDENCE = 0.75;

type Tier = 'unconfirmed' | 'confirmed';

// Builds and fires "new radar contact" radio calls for the PLAYER ship's radar.
// Each newly-formed track is announced once — "new radar contact, bra <bearing>
// <range> <aspect>" — stitched from the clips in public/audio. The AudioPlayer's
// lock + cooldown keep it from spamming when several contacts appear at once.
export class RadarVoice {
  // The highest tier already spoken for each live track.
  private announced = new Map<number, Tier>();

  constructor(private readonly audio: AudioPlayer) {}

  // Call once per frame with the player ship. Announces at most one new contact
  // per call; if the cooldown/lock blocks it, the contact stays pending and is
  // retried on a later frame.
  update(player: PlayerShip): void {
    const tracks = player.radar.getTracks();
    const liveIds = new Set<number>();
    let pending: { track: Track; tier: Tier } | null = null;

    // Tiering needs both new lead-in phrases recorded; without them every
    // contact is read out once, as before.
    const tiered = this.audio.hasClip('plr-radar-contact') && this.audio.hasClip('plr-track-confirmed');

    for (const track of tracks) {
      liveIds.add(track.id);
      // Wait until the track has matured (age > 2) before reading it out.
      if (pending || track.age <= CONTACT_MIN_AGE) continue;
      const spoken = this.announced.get(track.id);
      const tier: Tier = !tiered || track.confidence >= CONTACT_CONFIRMED_CONFIDENCE ? 'confirmed' : 'unconfirmed';
      // Speak a tier once; a track heard as "contact" is heard again when it
      // is confirmed, but a confirmed one never goes back to "contact".
      if (spoken === 'confirmed' || (spoken === 'unconfirmed' && tier === 'unconfirmed')) continue;
      pending = { track, tier };
    }

    if (pending && this.audio.playMessage(this.buildContactCall(player, pending.track, tiered ? pending.tier : null))) {
      this.announced.set(pending.track.id, pending.tier);
    }

    // Forget ids no longer tracked (track ids are never reused) to bound memory.
    for (const id of this.announced.keys()) {
      if (!liveIds.has(id)) this.announced.delete(id);
    }
  }

  private buildContactCall(player: PlayerShip, track: Track, tier: Tier | null): string[] {
    const pos = player.getPosition();

    // Bearing relative to the player's nose, so a contact dead ahead reads 0.
    const worldBearing = Phaser.Math.RadToDeg(Math.atan2(track.pos.y - pos.y, track.pos.x - pos.x));
    const bearing = Math.round(this.wrap360(worldBearing - player.getDirection())) % 360;
    const rangePx = Phaser.Math.Distance.Between(pos.x, pos.y, track.pos.x, track.pos.y);
    // Snap to the nearest available range bucket (100…1000) and clamp.
    const rangeBucket = Phaser.Math.Clamp(
      Math.round(rangePx / RANGE_STEP_PX) * RANGE_STEP_PX,
      RANGE_MIN_PX,
      RANGE_MAX_PX,
    );

    return [
      tier === 'unconfirmed' ? 'plr-radar-contact' : tier === 'confirmed' ? 'plr-track-confirmed' : 'new-radar-contact',
      'bra',
      ...this.spokenDigits(bearing, 3),
      'for',
      String(rangeBucket),
      GameMath.getAspect(track.dir, track.pos, pos),
    ];
  }

  // Split a non-negative integer into spoken-digit clip keys, optionally
  // zero-padded to a fixed width (bearing → 3 digits, e.g. 90 → zero nine zero).
  private spokenDigits(value: number, width = 0): string[] {
    return [...String(Math.max(0, value)).padStart(width, '0')].map(d => DIGIT_WORDS[Number(d)]);
  }

  private wrap360(deg: number): number {
    return ((deg % 360) + 360) % 360;
  }
}
