/**
 * Whether cleaning the mic's sound (GTCRN, through the sherpa-onnx already installed) would stop a noise being taken
 * for speech: a recording is run through his speech detector as it is and cleaned, and both are counted.
 *
 *   npm run noise-check -- typing.wav            a recording of the noise alone (your keyboard, half a minute of it)
 *   npm run noise-check -- typing.wav talk.wav   and of you talking over it: speech must still be found once cleaned
 *
 * Any WAV at 16 kHz mono, as QuickTime's or Voice Memos' turned with
 *   afconvert -f WAVE -d LEI16@16000 -c 1 in.m4a typing.wav
 *
 * Not part of his hearing: on 2026-12-05 made-up key clicks were cut by 19 to 26 dB and speech left alone, at about
 * 4% of a core, but those clicks never fooled the detector to begin with, and what did on the user's Mac that night
 * may have been a film. A real recording decides. The model (0.5 MB) is fetched to models/ the first time.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
const MODEL_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models/gtcrn_simple.onnx';
const MODEL = path.join(desktop, 'models', 'gtcrn_simple.onnx');
const VAD_MODEL = path.join(desktop, 'models', 'silero_vad.onnx');
const RATE = 16000;
/** As speech/service.js listens. */
const WINDOW = 512;
const DETECTOR = { threshold: 0.5, minSilenceDuration: 0.6, minSpeechDuration: 0.2, windowSize: WINDOW, maxSpeechDuration: 20 };

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Give it a recording: npm run noise-check -- typing.wav [talking-over-it.wav]');
  process.exit(2);
}
if (!fs.existsSync(VAD_MODEL)) {
  console.error('His speech detector isn’t here yet: npm run models');
  process.exit(2);
}
if (!fs.existsSync(MODEL)) {
  console.log('Fetching the cleaning model (0.5 MB)…');
  const got = await fetch(MODEL_URL);
  if (!got.ok) throw new Error(`Couldn’t fetch it: ${got.status}`);
  fs.writeFileSync(MODEL, Buffer.from(await got.arrayBuffer()));
}

/** Seconds the detector called speech, and in how many stretches. */
function heard(samples) {
  const vad = new sherpa.Vad({ sileroVad: { model: VAD_MODEL, ...DETECTOR }, sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0 }, 60);
  let on = 0;
  let stretches = 0;
  let was = false;
  for (let at = 0; at + WINDOW <= samples.length; at += WINDOW) {
    vad.acceptWaveform(samples.subarray(at, at + WINDOW));
    const now = vad.isDetected();
    if (now) on += WINDOW;
    if (now && !was) stretches += 1;
    was = now;
    while (!vad.isEmpty()) vad.pop();
  }
  return { seconds: on / RATE, stretches };
}

/** The recording cleaned, a tenth of a second at a time as the mic's would be, and how long that took. */
function cleaned(samples) {
  const denoiser = new sherpa.OnlineSpeechDenoiser({ model: { gtcrn: { model: MODEL }, numThreads: 1, debug: 0, provider: 'cpu' } });
  const parts = [];
  const began = performance.now();
  for (let at = 0; at < samples.length; at += 1600) parts.push(denoiser.run({ samples: samples.slice(at, at + 1600), sampleRate: RATE }, false).samples);
  parts.push(denoiser.flush(false).samples);
  const ms = performance.now() - began;
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return { out, ms };
}

const level = (samples) => Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / Math.max(1, samples.length));
const said = ({ seconds, stretches }) => `${seconds.toFixed(1)} s taken for speech, in ${stretches} stretch${stretches === 1 ? '' : 'es'}`;

for (const [index, file] of files.entries()) {
  const wave = sherpa.readWave(file);
  if (wave.sampleRate !== RATE) {
    console.error(`${file} is at ${wave.sampleRate} Hz: it has to be 16000 (afconvert -f WAVE -d LEI16@16000 -c 1).`);
    process.exit(2);
  }
  const length = wave.samples.length / RATE;
  const { out, ms } = cleaned(wave.samples);
  const before = heard(wave.samples);
  const after = heard(out);
  console.log(`\n${path.basename(file)} (${length.toFixed(1)} s${index ? ', talking over the noise' : ', the noise alone'})`);
  console.log(`  as it is: ${said(before)}`);
  console.log(`  cleaned:  ${said(after)}`);
  console.log(`  level ${(20 * Math.log10(level(out) / Math.max(1e-9, level(wave.samples)))).toFixed(1)} dB · cleaning took ${ms.toFixed(0)} ms (${((ms / 1000 / length) * 100).toFixed(1)}% of one core)`);
  if (!index) console.log(before.seconds < 0.5 ? '  → The detector isn’t fooled by this noise as it is: cleaning would change nothing here.' : after.seconds < before.seconds / 4 ? '  → Cleaning stops most of it being taken for speech: worth building in.' : '  → Still taken for speech once cleaned: cleaning wouldn’t fix this.');
  else console.log(after.seconds >= before.seconds * 0.8 ? '  → Your speech is still found once cleaned.' : '  → Cleaning loses some of your speech: not safe to build in as it is.');
}
