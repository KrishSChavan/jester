/**
 * What's read at a pause is what was said only if nothing more came after it, however softly (speech/room.js, after
 * Freefall's EarlyTranscriber): a word too quiet for the detector still makes the whole be read again. And a
 * push-to-talk let go after a quiet moment uses its last partial, with no second reading of the same words.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { judged, scored, worthLearning } from '../desktop/src/main/voiceprint.js';
import { named, wakesEarly } from '../desktop/src/main/wake.js';
import { AFTER_MIN_DB, createRoom, dbfs } from '../desktop/src/main/speech/room.js';

const RATE = 16000;
const WINDOW = 512;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const windowAt = (level) => new Float32Array(WINDOW).fill(level);
/** A level `db` below full scale, as a constant window's sample value. */
const at = (db) => 10 ** (db / 20);

test('a window’s loudness, and the room’s: a soft word over a fan, or in a quiet room, is more than the room', () => {
  assert.equal(dbfs(new Float32Array(WINDOW)), -120);
  assert.ok(Math.abs(dbfs(windowAt(at(-30))) - -30) < 0.01);
  // A fan at -50 dB: learned before anyone talks, it's the room.
  const fan = createRoom();
  for (let i = 0; i < 100; i += 1) fan.hear(windowAt(at(-50)));
  assert.ok(Math.abs(fan.floor - -50) < 1, String(fan.floor));
  assert.equal(fan.hear(windowAt(at(-50)), { talking: true }), false, 'the fan alone is quiet');
  assert.equal(fan.hear(windowAt(at(-40)), { talking: true }), true, 'a soft word 10 dB over it is not');
  // While someone's talking, a soft word doesn't raise the floor over itself.
  for (let i = 0; i < 50; i += 1) fan.hear(windowAt(at(-40)), { talking: true });
  assert.ok(fan.floor < -49, String(fan.floor));
  // A quiet room: anything over AFTER_MIN_DB counts, however far under the voice it is.
  const quiet = createRoom();
  for (let i = 0; i < 100; i += 1) quiet.hear(windowAt(at(-80)));
  assert.equal(quiet.hear(windowAt(at(AFTER_MIN_DB - 2)), { talking: true }), false);
  assert.equal(quiet.hear(windowAt(at(AFTER_MIN_DB + 2)), { talking: true }), true);
  // The first fifth of a second of a voice, before the detector's sure of it, hardly moves the room.
  const before = createRoom();
  for (let i = 0; i < 30; i += 1) before.hear(windowAt(at(-55)));
  const floor = before.floor;
  for (let i = 0; i < 6; i += 1) before.hear(windowAt(0.7));
  assert.ok(before.floor - floor < 2, `${floor} → ${before.floor}`);
  // A loud fan, already on, becomes the room all the same, within a few seconds (32 ms windows).
  const loud = createRoom();
  let windows = 0;
  while (loud.hear(windowAt(at(-40)), { talking: false }) && windows < 1000) windows += 1;
  assert.ok(windows * 32 < 6000, `${windows * 32} ms`);
});

/** The speech service with a detector that hears anything over 0.5 as speech, and a recognizer that counts its readings. */
function service() {
  let receive;
  let time = 100000;
  const messages = [];
  const reads = [];
  class Vad {
    constructor({ sileroVad }) { this.config = sileroVad; this.reset(); }
    reset() { this.detected = false; this.voiced = 0; this.quiet = 0; this.segments = 0; }
    acceptWaveform(samples) {
      // A negative window is a voice from across the room: speech to the detector, under the room's measure.
      if (samples[0] > this.config.threshold || samples[0] < 0) {
        this.voiced += samples.length;
        this.quiet = 0;
        if (this.voiced / RATE >= this.config.minSpeechDuration) this.detected = true;
      } else {
        this.voiced = 0;
        this.quiet += samples.length;
        if (this.detected && this.quiet / RATE >= this.config.minSilenceDuration) {
          this.segments++;
          this.detected = false;
        }
      }
    }
    isDetected() { return this.detected; }
    isEmpty() { return !this.segments; }
    pop() { this.segments--; }
    flush() { if (this.detected) this.segments++; this.detected = false; }
  }
  class OfflineRecognizer {
    createStream() { return { acceptWaveform: (wave) => { this.wave = wave; } }; }
    // What it reads: how many windows, so a reading of more audio is told from one of less.
    decodeAsync() { reads.push(this.wave.samples.length); time += 40; return Promise.resolve({ text: `Jester, words ${reads.length}` }); }
  }
  const source = fs.readFileSync(new URL('../desktop/src/main/speech/service.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace('import.meta.url', "'file:///speech/service.js'");
  vm.runInNewContext(source, {
    fs: { existsSync: () => false }, path: {},
    createRequire: () => () => ({ Vad, OfflineRecognizer, SpeakerEmbeddingExtractor: class {} }),
    judged, scored, worthLearning, named, wakesEarly, createRoom,
    createCloudHearing: () => null,
    modelDir: () => '', SPEECH_MODELS: { fake: { kind: 'offline', config: () => ({}) } }, VAD_MODEL: '', VOICE_MODEL: '',
    process: { env: {}, parentPort: { postMessage: (message) => messages.push(message), on: (_name, fn) => { receive = fn; } } },
    performance: { now: () => time }, Date: { now: () => time }, Float32Array, console
  });
  const post = (data) => receive({ data });
  return {
    messages, reads, post,
    async feed(seconds, level) {
      for (let frames = Math.round(seconds * RATE / WINDOW); frames > 0; frames--) {
        time += WINDOW / RATE * 1000;
        await post({ type: 'audio', samples: windowAt(level) });
      }
      await flush();
    }
  };
}

const VOICE = 0.7;
const FAN = at(-50);
const SOFT = at(-38);

async function listening() {
  const s = service();
  await s.post({ type: 'start', model: 'fake' });
  await s.post({ type: 'listen' });
  // A no-name stretch of his voice isn't looked at for his name while teaching: only what the pause reads counts here.
  await s.post({ type: 'teaching', on: true });
  await s.post({ type: 'teaching', on: false });
  return s;
}

test('nothing after the pause: what was read there is what’s heard, read once', async () => {
  const s = await listening();
  await s.feed(1, FAN);
  await s.feed(1, VOICE);
  await s.feed(0.35, FAN);
  const early = s.messages.find((m) => m.type === 'early');
  assert.ok(early, 'read at the pause');
  assert.ok(early.afterMs >= 300 && early.afterMs < 400, String(early.afterMs));
  const before = s.reads.length;
  await s.feed(0.4, FAN);
  const heard = s.messages.find((m) => m.type === 'heard');
  assert.equal(heard.early, true);
  assert.equal(heard.text, early.text);
  assert.equal(s.reads.length, before, 'no second reading');
  assert.equal(s.messages.some((m) => m.type === 'resumed'), false, 'the fan is the room, not more said');
});

test('a soft word after the pause, too quiet for the detector: the whole is read again once it’s over', async () => {
  const s = await listening();
  await s.feed(1, FAN);
  await s.feed(1, VOICE);
  await s.feed(0.35, FAN);
  const early = s.messages.find((m) => m.type === 'early');
  assert.ok(early);
  // "…please", said low: 12 dB over the fan, far under what the detector calls speech.
  await s.feed(0.15, SOFT);
  assert.deepEqual(s.messages.filter((m) => m.type === 'resumed').map((m) => m.soft), [true]);
  await s.feed(0.7, FAN);
  const heard = s.messages.find((m) => m.type === 'heard');
  assert.ok(heard);
  assert.equal(heard.early, undefined, 'read whole, not taken from the pause');
  assert.notEqual(heard.text, early.text);
  assert.ok(s.reads.at(-1) > s.reads[0], 'the second reading has more of it');
});

test('while he’s talking, his own voice after the pause doesn’t count as more said', async () => {
  const s = await listening();
  await s.feed(1, FAN);
  await s.feed(1, VOICE);
  await s.feed(0.35, FAN);
  await s.post({ type: 'speaking', on: true });
  await s.feed(0.15, SOFT);
  assert.equal(s.messages.some((m) => m.type === 'resumed'), false);
});

test('push-to-talk let go after a quiet moment: the last partial is the command, with no second reading', async () => {
  const s = service();
  await s.post({ type: 'start', model: 'fake' });
  await s.post({ type: 'begin' });
  await s.feed(0.5, FAN);
  // The last partial is read 0.35 s after the last word, once the detector's heard them stop; let go 0.1 s later.
  await s.feed(0.85, VOICE);
  await s.feed(0.45, FAN);
  const partials = s.messages.filter((m) => m.type === 'partial');
  assert.ok(partials.length >= 1);
  const reads = s.reads.length;
  await s.post({ type: 'end' });
  await flush();
  const final = s.messages.find((m) => m.type === 'final');
  assert.equal(final.reused, true);
  assert.equal(final.text, partials.at(-1).text);
  assert.equal(final.decodeMs, 0);
  assert.equal(final.savedMs, 40, 'what reading it again would have cost');
  assert.equal(s.reads.length, reads, 'nothing read again');

  // Something said after the last partial, if only softly: read whole, as before.
  const t = service();
  await t.post({ type: 'start', model: 'fake' });
  await t.post({ type: 'begin' });
  await t.feed(0.5, FAN);
  await t.feed(0.85, VOICE);
  await t.feed(0.45, FAN);
  // Under the 0.5 s a new partial waits for, so the last one doesn't have it.
  await t.feed(0.1, SOFT);
  const readsT = t.reads.length;
  await t.post({ type: 'end' });
  await flush();
  const whole = t.messages.find((m) => m.type === 'final');
  assert.equal(whole.reused, undefined);
  assert.equal(t.reads.length, readsT + 1);
});

test('push-to-talk let go right after a word too far off for the room’s measure: read whole, not the last partial', async () => {
  // 2026-12-17 review: "Jester play the office on Hulu" from across the room, let go right after "Hulu". The last
  // partial ("…on") was read before it; only the detector heard "Hulu", at about -58 dB.
  const s = service();
  await s.post({ type: 'start', model: 'fake' });
  await s.post({ type: 'begin' });
  await s.feed(0.5, 0);
  await s.feed(1, VOICE);
  await s.feed(0.35, -at(-58));
  assert.ok(s.messages.some((m) => m.type === 'partial'));
  const reads = s.reads.length;
  await s.post({ type: 'end' });
  await flush();
  const final = s.messages.find((m) => m.type === 'final');
  assert.equal(final.reused, undefined, 'not the partial');
  assert.equal(s.reads.length, reads + 1, 'read whole');
  assert.ok(s.reads.at(-1) > s.reads[0]);
});

test('music under the pause isn’t more said: the reading made there stands, and isn’t made again', async () => {
  // 2026-12-17 review: music at -35 dB, 4 dB either way, threw the pause's reading away in 107 of 200. Its loud
  // moments are now the room's own, and one loud moment is no word (SOFT_RUN).
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const music = () => at(-35 + 4 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()));
  let thrown = 0;
  for (let trial = 0; trial < 20; trial += 1) {
    const s = await listening();
    const feed = async (seconds, level) => {
      for (let frames = Math.round(seconds * RATE / WINDOW); frames > 0; frames--) await s.feed(WINDOW / RATE, level());
    };
    await feed(6, music);
    await s.feed(1, VOICE);
    await feed(0.7, music);
    assert.ok(s.messages.some((m) => m.type === 'early'));
    const heard = s.messages.find((m) => m.type === 'heard');
    assert.ok(heard);
    if (!heard.early) thrown += 1;
  }
  assert.equal(thrown, 0);
});
