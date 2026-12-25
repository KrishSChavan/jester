/**
 * What Smart Turn reads of a turn: the log-mel picture of its last eight seconds that Whisper's models take.
 *
 * A port of Pipecat's _whisper_features.py (v1.19.0, "Copyright (c) 2024-2026, Daily", BSD-2-Clause), which is
 * itself derived from Hugging Face Transformers' WhisperFeatureExtractor ("Copyright 2022, 2023 The HuggingFace Inc.
 * team and the librosa & torchaudio authors", Apache-2.0; modified by Daily, and here into JavaScript). Both notices
 * are in LICENSE beside this. tests/desktop-smart-turn.test.mjs holds it to what the Python wrote, within 1e-5.
 *
 * Pure: samples in, numbers out.
 */

const N_FFT = 400;
const HOP = 160;
const BINS = N_FFT / 2 + 1;
const RATE = 16000;
export const MELS = 80;
export const FRAMES = 800;
/** The last eight seconds of the turn. */
export const TURN_SAMPLES = RATE * 8;
const PAD = N_FFT / 2;

/** Hertz to mels and back, on Slaney's scale. */
const LOG_STEP = 27 / Math.log(6.4);
const toMel = (hz) => (hz >= 1000 ? 15 + Math.log(hz / 1000) * LOG_STEP : (3 * hz) / 200);
const toHz = (mel) => (mel >= 15 ? 1000 * Math.exp((mel - 15) / LOG_STEP) : (200 * mel) / 3);

const HANN = Float64Array.from({ length: N_FFT }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT));

/** The mel filters, each as where it starts and its weights from there: most of the 201 bins are nothing to it. */
const FILTERS = (() => {
  const top = toMel(RATE / 2);
  const edges = Array.from({ length: MELS + 2 }, (_, i) => toHz((top * i) / (MELS + 1)));
  return Array.from({ length: MELS }, (_, m) => {
    const [low, mid, high] = edges.slice(m, m + 3);
    const weights = Array.from({ length: BINS }, (_, k) => {
      const hz = (k * RATE) / N_FFT;
      return (Math.max(0, Math.min((hz - low) / (mid - low), (high - hz) / (high - mid))) * 2) / (high - low);
    });
    const from = weights.findIndex((weight) => weight > 0);
    const to = weights.findLastIndex((weight) => weight > 0);
    return { from: Math.max(0, from), weights: Float64Array.from(from < 0 ? [] : weights.slice(from, to + 1)) };
  });
})();

/** 400 points is 4·4·5·5: a Fourier transform by those, in place of the power of two most are written for. */
const FACTORS = [4, 4, 5, 5];
const COS = Float64Array.from({ length: N_FFT }, (_, i) => Math.cos((2 * Math.PI * i) / N_FFT));
const SIN = Float64Array.from({ length: N_FFT }, (_, i) => -Math.sin((2 * Math.PI * i) / N_FFT));
const partRe = new Float64Array(5);
const partIm = new Float64Array(5);

/** Transforms `n` values of `input`, `stride` apart from `at`, into re/im from `out`. */
function transform(input, at, stride, re, im, out, n, level) {
  if (n === 1) {
    re[out] = input[at];
    im[out] = 0;
    return;
  }
  const radix = FACTORS[level];
  const part = n / radix;
  for (let r = 0; r < radix; r += 1) transform(input, at + r * stride, stride * radix, re, im, out + r * part, part, level + 1);
  const turn = N_FFT / n;
  for (let k = 0; k < part; k += 1) {
    for (let r = 0; r < radix; r += 1) {
      const i = out + r * part + k;
      const w = (r * k * turn) % N_FFT;
      partRe[r] = re[i] * COS[w] - im[i] * SIN[w];
      partIm[r] = re[i] * SIN[w] + im[i] * COS[w];
    }
    for (let q = 0; q < radix; q += 1) {
      let sumRe = 0;
      let sumIm = 0;
      for (let r = 0; r < radix; r += 1) {
        const w = (((r * q * N_FFT) / radix) | 0) % N_FFT;
        sumRe += partRe[r] * COS[w] - partIm[r] * SIN[w];
        sumIm += partRe[r] * SIN[w] + partIm[r] * COS[w];
      }
      const i = out + q * part + k;
      re[i] = sumRe;
      im[i] = sumIm;
    }
  }
}

/** The turn's last eight seconds, evened out as a whole: with less than that, silence comes before it, not after. */
function windowed(samples) {
  const audio = new Float32Array(TURN_SAMPLES);
  const last = samples.length > TURN_SAMPLES ? samples.subarray(samples.length - TURN_SAMPLES) : samples;
  audio.set(last, TURN_SAMPLES - last.length);
  let sum = 0;
  for (const value of audio) sum += value;
  const mean = Math.fround(sum / TURN_SAMPLES);
  let spread = 0;
  for (const value of audio) spread += (value - mean) ** 2;
  const scale = Math.fround(Math.sqrt(spread / TURN_SAMPLES + 1e-7));
  // Padded at each end with what's there the other way round.
  const padded = new Float64Array(TURN_SAMPLES + 2 * PAD);
  for (let i = 0; i < TURN_SAMPLES; i += 1) padded[PAD + i] = Math.fround(Math.fround(audio[i] - mean) / scale);
  for (let i = 1; i <= PAD; i += 1) {
    padded[PAD - i] = padded[PAD + i];
    padded[PAD + TURN_SAMPLES - 1 + i] = padded[PAD + TURN_SAMPLES - 1 - i];
  }
  return { padded, silent: TURN_SAMPLES - last.length };
}

/**
 * @param {Float32Array} samples  the whole turn so far, 16 kHz mono, -1 to 1
 * @returns {Float32Array}  80 rows of 800: a mel a row, 10 ms a column
 */
export function turnFeatures(samples) {
  const { padded, silent } = windowed(samples);
  const out = new Float32Array(MELS * FRAMES);
  const logs = new Float64Array(MELS * FRAMES);
  const frame = new Float64Array(N_FFT);
  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  const power = new Float64Array(BINS);
  let most = -Infinity;
  /** A frame that's all of the silence before the turn is the same as the last one. */
  let still = -1;
  for (let t = 0; t < FRAMES; t += 1) {
    const from = t * HOP;
    const inSilence = from + N_FFT <= silent + PAD;
    if (inSilence && still >= 0) {
      for (let m = 0; m < MELS; m += 1) logs[m * FRAMES + t] = logs[m * FRAMES + still];
      continue;
    }
    for (let n = 0; n < N_FFT; n += 1) frame[n] = padded[from + n] * HANN[n];
    transform(frame, 0, 1, re, im, 0, N_FFT, 0);
    for (let k = 0; k < BINS; k += 1) power[k] = re[k] * re[k] + im[k] * im[k];
    for (let m = 0; m < MELS; m += 1) {
      const { from: low, weights } = FILTERS[m];
      let sum = 0;
      for (let k = 0; k < weights.length; k += 1) sum += weights[k] * power[low + k];
      const value = Math.log10(Math.max(1e-10, sum));
      logs[m * FRAMES + t] = value;
      if (value > most) most = value;
    }
    if (inSilence) still = t;
  }
  for (let i = 0; i < logs.length; i += 1) out[i] = (Math.max(logs[i], most - 8) + 4) / 4;
  return out;
}
