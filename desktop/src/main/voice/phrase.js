/**
 * Where to take a line up again after he was stopped part-way through it: the start of the phrase he was on, which is
 * the last quiet gap in the sound before he stopped. Kokoro leaves one at each comma and full stop.
 */

import { wav } from './voices.js';

/** Quieter than this is a gap between phrases, against a voice whose words peak near 0.3 to 0.9. */
const QUIET = 0.02;
/** A gap as long as this is a breath between phrases: the stop in "stop" is quiet too, for less. */
const GAP_S = 0.08;
/** He was only just into the phrase: too little to be worth going back for less than the one before. */
const LEAST_S = 0.25;
/** Kept of the gap, so the phrase doesn't start on a click. */
const LEAD_S = 0.03;
const HEADER = 44;

/**
 * @param {Uint8Array} bytes  a WAV as voices.js wav makes it: 16-bit, one channel
 * @param {number} at  how far into it he was, in seconds
 * @returns {{bytes:Uint8Array, from:number}}  the sound from there on, and where that is; the whole of it from 0 when
 *   there's no gap before, or it isn't such a WAV
 */
export function fromPhrase(bytes, at) {
  const whole = { bytes, from: 0 };
  if (!(bytes?.length > HEADER) || !(at > 0)) return whole;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x52494646 || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1 || view.getUint16(34, true) !== 16) return whole;
  const rate = view.getUint32(24, true);
  const count = Math.floor((bytes.length - HEADER) / 2);
  const sample = (index) => view.getInt16(HEADER + index * 2, true) / 32768;
  const end = Math.min(count, Math.round((at - LEAST_S) * rate));
  let quiet = 0;
  let start = 0;
  for (let index = 0; index < end; index += 1) {
    if (Math.abs(sample(index)) < QUIET) quiet += 1;
    else {
      if (quiet >= GAP_S * rate && quiet < index) start = index;
      quiet = 0;
    }
  }
  start = Math.max(0, start - Math.round(LEAD_S * rate));
  if (!start) return whole;
  return { bytes: wav(Float32Array.from({ length: count - start }, (_, index) => sample(start + index)), rate), from: start / rate };
}
