/**
 * The tone of a voice, a frame at a time, for his orb: how loud, how high
 * against the speaker's usual pitch, and how its sound spreads over 24 bands
 * from 90 Hz to 7 kHz. The voice page (voice.js) reads it from the mic while
 * he listens and from his own voice while he speaks; his window and the pill
 * draw from it (home/orb-sound.js). Nothing here touches the page, so tests
 * run it on made-up sound.
 *
 * The user, 2026-12-04: the listening orb "pulses with my tone as I speak to
 * it", and the speaking one "to the tone that it speaks in". Picked in the Orb
 * Audition page, where the same measures drove six designs.
 */

export const BANDS = 24;
const LOW_HZ = 90;
const HIGH_HZ = 7000;
/** Edges of the 24 bands, spaced evenly in pitch. */
export const BAND_EDGES = Array.from({ length: BANDS + 1 }, (_, i) => LOW_HZ * Math.pow(HIGH_HZ / LOW_HZ, i / BANDS));
/** A band this quiet (dB, as an AnalyserNode reports) is empty, this loud full. */
const BAND_FLOOR_DB = -92;
const BAND_SPAN_DB = 58;
/** Pitch is looked for between these: low men to high women and children. */
const MIN_HZ = 65;
const MAX_HZ = 420;
/** Quieter than this, there's no voice to find the pitch of. */
const VOICED_DB = -50;
/** How long, in seconds of voiced sound, a speaker's usual pitch takes to follow a change. */
const USUAL_SECONDS = 15;

const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));

/** Loudness as dBFS. */
export function dbOf(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return 20 * Math.log10(Math.sqrt(sum / Math.max(1, samples.length)) + 1e-9);
}

/**
 * The pitch of a stretch of sound in Hz, or 0 where nothing repeats (breath, an "s", silence): YIN, the period whose
 * difference from itself is smallest against the average, the first under a threshold so a double period isn't taken.
 */
export function pitchOf(samples, rate) {
  const minLag = Math.max(2, Math.floor(rate / MAX_HZ));
  const maxLag = Math.min(Math.floor(rate / MIN_HZ), samples.length >> 1);
  if (maxLag <= minLag) return 0;
  const span = samples.length - maxLag;
  const norm = new Float32Array(maxLag + 1);
  norm[0] = 1;
  let running = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < span; i++) {
      const d = samples[i] - samples[i + lag];
      sum += d * d;
    }
    running += sum;
    norm[lag] = running ? (sum * lag) / running : 1;
  }
  let best = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (norm[lag] < 0.15) {
      while (lag + 1 <= maxLag && norm[lag + 1] < norm[lag]) lag++;
      best = lag;
      break;
    }
  }
  if (best < 0) return 0;
  const a = norm[best - 1];
  const b = norm[best];
  const c = best < maxLag ? norm[best + 1] : b;
  const bend = a + c - 2 * b;
  const shift = bend ? clamp((a - c) / (2 * bend), -1, 1) : 0;
  return rate / (best + shift);
}

/** Every `factor`th sample, each the mean of its stretch: high sound folded away before the pitch is looked for. */
function decimate(samples, factor) {
  if (factor <= 1) return samples;
  const out = new Float32Array(Math.floor(samples.length / factor));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let j = 0; j < factor; j++) sum += samples[i * factor + j];
    out[i] = sum / factor;
  }
  return out;
}

/**
 * What an AnalyserNode's getFloatFrequencyData gives (dB per bin, fftSize/2 of them), worked out from samples here:
 * for a page whose analyser hands back nothing, though its mic's samples come (his website on an iPhone, maybe).
 * Blackman-windowed, as the analyser's are; `samples.length` must be a power of two.
 */
export function spectrumOf(samples) {
  const n = samples.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
    re[i] = samples[i] * w;
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const step = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < size / 2; k++) {
        const cos = Math.cos(step * k);
        const sin = Math.sin(step * k);
        const a = start + k;
        const b = a + size / 2;
        const tr = re[b] * cos - im[b] * sin;
        const ti = re[b] * sin + im[b] * cos;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  const out = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) out[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / n + 1e-12);
  return out;
}

/**
 * The 24 bands from an AnalyserNode's frequency data (dB per bin), each 0 to 1: the loudest bin in it, from
 * BAND_FLOOR_DB up.
 */
export function bandsOf(freqDb, rate, fftSize) {
  const binHz = rate / fftSize;
  const out = new Array(BANDS);
  for (let b = 0; b < BANDS; b++) {
    const from = Math.floor(BAND_EDGES[b] / binHz);
    const to = Math.max(from + 1, Math.ceil(BAND_EDGES[b + 1] / binHz));
    let most = -Infinity;
    for (let i = from; i < to && i < freqDb.length; i++) if (freqDb[i] > most) most = freqDb[i];
    out[b] = Number.isFinite(most) ? clamp((most - BAND_FLOOR_DB) / BAND_SPAN_DB) : 0;
  }
  return out;
}

/**
 * Semitones above 55 Hz. A period counted twice reads an octave low, and half a one an octave high: against a usual
 * pitch, a reading more than 9 below or 12 above is folded back by octaves.
 */
export function semitonesOf(hz, usual = null) {
  let semis = 12 * Math.log2(hz / 55);
  if (usual !== null) {
    while (semis - usual < -9) semis += 12;
    while (semis - usual > 12) semis -= 12;
  }
  return semis;
}

/**
 * One source's tone over time: its frames, and the speaker's usual pitch, learned from them. `frame(time, freq,
 * rate, fftSize)` takes an AnalyserNode's time-domain samples and frequency dB and returns
 * `{ db, hz, semis, bands }`: `semis` is how far above (or below) their usual the pitch is, 0 with no pitch.
 */
export function createToneTracker({ usualSeconds = USUAL_SECONDS } = {}) {
  /** The usual pitch, as semitones above 55 Hz; null until a voice is heard. */
  let usual = null;
  let lastAt = null;

  return {
    get usualHz() {
      return usual === null ? 0 : 55 * Math.pow(2, usual / 12);
    },
    frame(time, freq, rate, fftSize, at = Date.now()) {
      const dt = lastAt === null ? 0.033 : clamp((at - lastAt) / 1000, 0, 0.25);
      lastAt = at;
      const db = dbOf(time);
      let hz = 0;
      let semis = 0;
      if (db > VOICED_DB) {
        const factor = Math.max(1, Math.floor(rate / 16000));
        const found = pitchOf(decimate(time, factor), rate / factor);
        if (found > 0) {
          const heard = semitonesOf(found, usual);
          usual = usual === null ? heard : usual + (heard - usual) * Math.min(1, dt / usualSeconds);
          semis = heard - usual;
          hz = 55 * Math.pow(2, heard / 12);
        }
      }
      return { db: Math.round(db * 10) / 10, hz: Math.round(hz), semis: Math.round(semis * 100) / 100, bands: bandsOf(freq, rate, fftSize).map((v) => Math.round(v * 1000) / 1000) };
    }
  };
}
