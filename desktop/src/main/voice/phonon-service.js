/**
 * Jester's other voice, in a process of its own: Gradium's Phonon 31M English (Apache-2.0), through phonon-tts (MIT
 * or Apache-2.0), which is Phonon compiled to WebAssembly.
 *
 * phonon-tts is made for a browser: its own way in starts a Web Worker and fetches the weights. This is a process
 * already, so it uses the package's raw module on files that are here, as @micdrop/phonon does to run it in Node.
 *
 * Messages in:  start {dir} · say {id, text, voice, stream?, tight?} · drop {id}
 * Messages out: ready {loadMs} · part {id, bytes, mime, seconds} · sound {id, bytes, mime, seconds, tookMs} · error {id?, detail}
 *
 * It makes 80 ms at a time. `stream`: each PART_S of it goes as a `part` as soon as it's made, so he's heard before
 * the line's done; `sound` then has only how long it all was. Without, `sound` has the whole line, as Kokoro's does.
 *
 * One line is made at a time, in the order asked. `drop` takes a line out of the queue, or stops the one being made at
 * its next 80 ms.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { initSync, Model } from 'phonon-tts/raw';
import { trimmed, wav } from './voices.js';

const require = createRequire(import.meta.url);
/** The package's own: how freely it speaks, and where its chance starts, so a line said twice is said the same. */
const TEMPERATURE = 0.3;
const SEED = 4242424242424242n;
/** The first part is as short as keeps the next one ahead of it; later ones longer, as each is a sound of its own to start. */
const FIRST_PART_S = 0.24;
const PART_S = 0.8;
/** A part ends at the quietest moment of its last this much, so the join isn't heard. */
const JOIN_S = 0.04;

const port = process.parentPort;
let model = null;
let rate = 24000;
let folder = '';
/** Voices given to the model already: there's no taking one back out, so each is given once. */
const voices = new Map();
const queue = [];
let making = null;

const turn = () => new Promise((resolve) => setImmediate(resolve));

function start(dir) {
  folder = dir;
  // Relaxed SIMD where the engine has it, and the plain build where it hasn't.
  try {
    initSync({ module: fs.readFileSync(require.resolve('phonon-tts/wasm/phonon_tts_bg.wasm')) });
  } catch {
    initSync({ module: fs.readFileSync(require.resolve('phonon-tts/wasm/phonon_tts_simd_bg.wasm')) });
  }
  const read = (file) => fs.readFileSync(path.join(dir, file));
  return Model.load(read('model.q8.gguf'), read('tokenizer.json'), read('config.json'), 'q8', 'en', 'default', [], 'cpu');
}

function voiceIndex(file) {
  if (!voices.has(file)) voices.set(file, model.add_voice(fs.readFileSync(path.join(folder, file))));
  return voices.get(file);
}

const joined = (frames) => {
  const all = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
  let at = 0;
  for (const frame of frames) {
    all.set(frame, at);
    at += frame.length;
  }
  return all;
};

/** Where to part the sound: in the last JOIN_S of it, where it's nearest nothing and changing least. */
function joinAt(samples) {
  const from = Math.max(1, samples.length - Math.round(JOIN_S * rate));
  let at = samples.length;
  let least = Infinity;
  for (let index = from; index < samples.length; index += 1) {
    const rough = Math.abs(samples[index]) + Math.abs(samples[index] - samples[index - 1]);
    if (rough < least) [least, at] = [rough, index];
  }
  return at;
}

async function make(line, mine) {
  const started = Date.now();
  let frames = [];
  let seconds = 0;
  let sent = 0;
  /** What's made since the last part goes. `last`: and it's the end of the line. */
  const part = (last = false) => {
    let samples = joined(frames);
    frames = [];
    if (!sent || last) samples = trimmed(samples, rate, last && line.tight, { lead: !sent });
    if (!last) {
      // Mostly the quiet before he speaks: more of it first.
      if (samples.length < (sent ? PART_S : FIRST_PART_S) * rate * 0.7) return void frames.push(samples);
      const at = joinAt(samples);
      if (at < samples.length) frames.push(samples.slice(at));
      samples = samples.slice(0, at);
    }
    if (!samples.length) return;
    sent += 1;
    seconds += samples.length / rate;
    port.postMessage({ type: 'part', id: line.id, bytes: wav(samples, rate), mime: 'audio/wav', seconds: samples.length / rate });
  };
  model.start_generation(voiceIndex(line.voice), line.text, TEMPERATURE, SEED);
  try {
    while (mine.wanted && model.next_chunk() !== undefined) {
      while (mine.wanted) {
        const frame = await model.generation_step();
        if (!frame) break;
        frames.push(frame);
        const held = frames.reduce((sum, each) => sum + each.length, 0) / rate;
        if (line.stream && held >= (sent ? PART_S : FIRST_PART_S)) part();
        // So a `drop` can land: a step computes without letting go.
        await turn();
      }
    }
  } finally {
    model.stop_generation();
  }
  if (!mine.wanted) return;
  if (line.stream) part(true);
  const whole = line.stream ? null : trimmed(joined(frames), rate, line.tight);
  if (whole) seconds = whole.length / rate;
  if (!seconds) throw new Error('no-sound');
  port.postMessage({ type: 'sound', id: line.id, bytes: whole ? wav(whole, rate) : null, mime: 'audio/wav', seconds, tookMs: Date.now() - started });
}

async function pump() {
  if (making || !model || !queue.length) return;
  const line = queue.shift();
  making = { id: line.id, wanted: true };
  const mine = making;
  try {
    await make(line, mine);
  } catch (err) {
    if (mine.wanted) port.postMessage({ type: 'error', id: line.id, detail: String(err?.message || err) });
    // A trap leaves the model unusable, whatever's asked of it next: this process is started again.
    if (err instanceof WebAssembly.RuntimeError) process.exit(1);
  }
  making = null;
  pump();
}

port?.on('message', async ({ data }) => {
  if (data?.type === 'start') {
    const started = Date.now();
    try {
      const loaded = await start(data.dir);
      rate = loaded.sample_rate();
      model = loaded;
      port.postMessage({ type: 'ready', loadMs: Date.now() - started });
      pump();
    } catch (err) {
      port.postMessage({ type: 'error', detail: `load: ${String(err?.message || err)}` });
    }
  } else if (data?.type === 'say' && typeof data.text === 'string') {
    queue.push(data);
    pump();
  } else if (data?.type === 'drop') {
    const at = queue.findIndex((line) => line.id === data.id);
    if (at >= 0) queue.splice(at, 1);
    else if (making?.id === data.id) making.wanted = false;
  }
});
