/**
 * What his orb hears, smoothed into what it draws from: how loud (`L`), how
 * high against the speaker's usual (`P`, 0.5 for usual), a flare as each
 * syllable starts (`O`), the sound's 24 bands, and how far the hue turns. The
 * frames are the voice page's (src/voice/tone.js, about 30 a second): the mic's
 * while he listens, his own voice's while he speaks. The words of what he says
 * set its mood (orb-mood.js): colour, and how lively. No DOM, so tests run it.
 *
 * Where no frames come, it does without: listening for a spoken command with
 * the always-on mic off has the engine's five mic levels; speaking with no
 * voice page (his server's website, the computer's own voice) gets a gentle
 * made-up pulse, so he never looks frozen mid-sentence.
 */

import { LINE_MOODS, moodOfLine } from './orb-mood.js';

export const BAND_COUNT = 24;
/** A frame older than this is silence: the voice page stopped sending. */
const STALE_MS = 150;
/** The engine's mic levels count this long. */
const LEVELS_MS = 300;
/** Speaking this long with none of his voice's frames: there's no voice page, so the made-up pulse. */
const NO_EARS_MS = 1200;
/** Hue turned at most this far either way by pitch (degrees), as in the Orb Audition. */
const PITCH_HUE = 22;

const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
const toward = (from, to, rate, dt) => from + (to - from) * Math.min(1, rate * dt);

export function createSoundFollower() {
  const state = { L: 0, Le: 0, P: 0.5, O: 0, bands: new Float32Array(BAND_COUNT), hueShift: 0, energy: 1, speed: 1 };
  /** The latest frame of each source, with when it came. */
  const latest = { mic: null, out: null };
  const before = { mic: null, out: null };
  let levels = null;
  let mood = 'calm';
  let was = null;
  let since = 0;
  /** The mic's quiet, learned: a room's hum shouldn't move the orb. */
  let floorDb = -60;
  const bands = new Float32Array(BAND_COUNT);

  function onset(strength) {
    if (strength > state.O) state.O = strength;
  }

  return {
    state,
    get mood() {
      return mood;
    },
    /** A frame from the voice page: `{from: 'mic'|'out', db, hz, semis, bands}`. */
    tone(frame, at) {
      const from = frame?.from === 'mic' ? 'mic' : frame?.from === 'out' ? 'out' : null;
      if (!from) return;
      const next = { db: Number(frame.db), hz: Number(frame.hz) || 0, semis: Number(frame.semis) || 0, bands: Array.isArray(frame.bands) ? frame.bands : [], at };
      // A syllable starting: the bands rising together from one frame to the next.
      const last = before[from];
      if (last && at - last.at < STALE_MS * 2) {
        let flux = 0;
        for (let b = 0; b < BAND_COUNT; b++) flux += Math.max(0, (next.bands[b] || 0) - (last.bands[b] || 0));
        if (next.db > -50) onset(clamp((flux - 1.2) / 4));
      }
      before[from] = next;
      latest[from] = next;
    },
    /** The engine's five mic levels, 0 to 1, while it listens for a spoken command. */
    levels(five, at) {
      if (Array.isArray(five) && five.length) levels = { values: five.map((v) => clamp(Number(v) || 0)), at };
    },
    /** What he's saying: its words set the mood until he stops speaking. */
    say(text) {
      mood = moodOfLine(text).mood;
    },
    /** One step of `dt` seconds at `now` (ms), for the orb in `orbState`. */
    step(dt, now, orbState) {
      if (orbState !== was) {
        if (was === 'speaking') mood = 'calm';
        was = orbState;
        since = now;
      }
      const want = orbState === 'listening' ? 'mic' : orbState === 'speaking' ? 'out' : null;
      const frame = want ? latest[want] : null;
      let level = 0;
      let pitch = null;
      bands.fill(0);
      if (frame && now - frame.at < STALE_MS) {
        let low = -56;
        let span = 40;
        if (want === 'mic') {
          floorDb = frame.db < floorDb ? toward(floorDb, frame.db, 4, dt) : floorDb + Math.min(frame.db - floorDb, 3) * dt * 0.05;
          low = Math.max(-60, floorDb + 8);
          span = 34;
        }
        level = clamp((frame.db - low) / span);
        for (let b = 0; b < BAND_COUNT; b++) bands[b] = clamp(Number(frame.bands[b]) || 0);
        if (frame.hz > 0) pitch = clamp(0.5 + frame.semis / 9);
      } else if (want === 'mic' && levels && now - levels.at < LEVELS_MS) {
        // Five levels, spread over the 24 bands.
        level = Math.max(...levels.values);
        for (let b = 0; b < BAND_COUNT; b++) bands[b] = levels.values[Math.min(levels.values.length - 1, Math.floor((b / BAND_COUNT) * levels.values.length))];
      } else if (want === 'out' && now - since > NO_EARS_MS && !(latest.out && latest.out.at >= since)) {
        const t = now / 1000;
        level = clamp(0.32 + 0.16 * Math.sin(t * 7.3) + 0.1 * Math.sin(t * 3.1 + 1.3));
        for (let b = 0; b < BAND_COUNT; b++) bands[b] = level * Math.exp(-(((b - 8) / 6) ** 2));
        if (Math.sin(t * 7.3) > 0.97) onset(0.4);
      }

      state.L = toward(state.L, level, level > state.L ? 22 : 7, dt);
      state.P = pitch !== null ? toward(state.P, pitch, 10, dt) : toward(state.P, 0.5, 0.8, dt);
      state.O *= Math.exp(-dt / 0.16);
      for (let b = 0; b < BAND_COUNT; b++) state.bands[b] = bands[b] > state.bands[b] ? toward(state.bands[b], bands[b], 18, dt) : toward(state.bands[b], bands[b], 6, dt);
      const feel = orbState === 'speaking' ? LINE_MOODS[mood] || LINE_MOODS.calm : LINE_MOODS.calm;
      state.energy = toward(state.energy, feel.energy, 3, dt);
      state.speed = toward(state.speed, feel.speed, 3, dt);
      state.Le = clamp(state.L * state.energy);
      const turn = want ? (state.P - 0.5) * 2 * PITCH_HUE + feel.dh : 0;
      state.hueShift = toward(state.hueShift, turn, 5, dt);
      return state;
    }
  };
}
