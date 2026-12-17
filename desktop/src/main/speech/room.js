/**
 * How loud the room is, and whether a window of sound is above it: for telling a soft last word from quiet, after a
 * pause the speech service has already read what was said at (service.js readAhead, and a push-to-talk's last
 * partial). The detector there needs half a second's worth of confidence over a fifth of a second to call it talking
 * again, so a quiet "now", "too" or "please" after the pause, said low or over a fan, could be left out of what was
 * read. Anything louder than the room by AFTER_MARGIN_DB, or than AFTER_MIN_DB however quiet the room, counts as more
 * being said, and the reading made at the pause isn't used: the whole utterance is read again, once it's over.
 *
 * After Freefall's EarlyTranscriber (audio/early.py: after_margin_db 6, after_min_db SILENCE_DBFS + 3 = -52): before
 * anyone's talking, the room's level follows whatever's there (a fan that was already on); once they are, only quiet
 * moves it, so a soft last word can't raise the floor over itself.
 */

/** Louder than the room by this much is something being said. */
export const AFTER_MARGIN_DB = 6;
/** And this loud is, however quiet the room. */
export const AFTER_MIN_DB = -52;
/** Where the room's level starts, before anything's heard. */
const FIRST_FLOOR_DB = -60;
/** How much of each new window goes into the room's level. */
const FOLLOW = 0.05;
/**
 * A window this loud (Freefall's voice level: 12 dB over the room, and at least -45 dB) moves it only a tenth as much,
 * before anyone's talking: the first fifth of a second of a voice comes before the detector says it's one, and
 * mustn't lift the room to meet it. A loud fan still becomes the room, over several seconds.
 */
const VOICE_MARGIN_DB = 12;
const VOICE_MIN_DB = -45;
const FOLLOW_VOICE = 0.005;
/**
 * Music or the TV is a level that comes and goes: its louder moments, over a level learned as one number, would
 * count as more said in every pause (2026-12-17 review: music at -35 dB, 4 dB either way, threw away half of what
 * was read at a pause). So the room's own loud moments are kept too, the last ROOM_WINDOWS of them before anyone
 * talked (3 s of 32 ms windows), and more said must be louder than nearly all of them (ROOM_LOUD: all but the top
 * 2%) by ROOM_LOUD_MARGIN_DB. The last ONSET_WINDOWS before talking is noticed are left out: that's the voice itself,
 * before the detector was sure of it.
 */
const ROOM_WINDOWS = 94;
const ONSET_WINDOWS = 16;
const ROOM_LOUD = 0.98;
const ROOM_LOUD_MARGIN_DB = 3;

/** A window's loudness, in dB below full scale; -120 for silence. Samples are -1..1. */
export function dbfs(samples) {
  if (!samples?.length) return -120;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? Math.max(-120, 20 * Math.log10(rms)) : -120;
}

/** The room's level, kept window by window. */
export function createRoom({ floorDb = FIRST_FLOOR_DB } = {}) {
  let floor = floorDb;
  /** The room's last levels before anyone talked, and how loud it gets at most, as of when they began (`loudest`). */
  const recent = [];
  let wasTalking = false;
  let loudest = -Infinity;
  return {
    /**
     * One window, heard. `talking`: someone's in the middle of saying something, so only quiet moves the floor.
     * @returns {boolean} whether it's sound above the room: more being said
     */
    hear(samples, { talking = false } = {}) {
      const level = dbfs(samples);
      if (talking && !wasTalking) {
        recent.splice(Math.max(0, recent.length - ONSET_WINDOWS));
        const sorted = [...recent].sort((a, b) => a - b);
        loudest = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(ROOM_LOUD * sorted.length))] + ROOM_LOUD_MARGIN_DB : -Infinity;
      }
      wasTalking = talking;
      const sound = level > Math.max(AFTER_MIN_DB, floor + AFTER_MARGIN_DB, talking ? loudest : -Infinity);
      const voice = level > Math.max(VOICE_MIN_DB, floor + VOICE_MARGIN_DB);
      const follow = !sound ? FOLLOW : talking ? 0 : voice ? FOLLOW_VOICE : FOLLOW;
      floor = (1 - follow) * floor + follow * level;
      if (!talking) {
        recent.push(level);
        if (recent.length > ROOM_WINDOWS) recent.shift();
      }
      return sound;
    },
    get floor() {
      return floor;
    }
  };
}
