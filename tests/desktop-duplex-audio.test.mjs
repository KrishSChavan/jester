import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createSpeaker, systemVoice } from '../desktop/src/main/speaker.js';
import { wav } from '../desktop/src/main/voice/voices.js';
import { createToneTracker } from '../desktop/src/voice/tone.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

function processes() {
  const calls = [];
  const spawn = (file, args) => {
    const child = new EventEmitter();
    child.stdin = { on: () => undefined, end: (text) => { child.text = text; } };
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('exit', 1); };
    calls.push({ file, args, child });
    return child;
  };
  return { calls, spawn };
}

test('stopping the native fallback prevents a failed Mac voice from restarting in its default voice', async () => {
  const { calls, spawn } = processes();
  const voice = systemVoice({ platform: 'darwin', spawnImpl: spawn });
  const said = voice.say('Old speech.');
  calls[0].child.emit('exit', 1);
  // Stop in the microtask gap before say() considers trying the default voice.
  voice.stop();
  await said;
  assert.equal(calls.length, 1);
});

test('a newer native line invalidates the previous line even if killing it reports a voice failure', async () => {
  const { calls, spawn } = processes();
  const voice = systemVoice({ platform: 'darwin', spawnImpl: spawn });
  const old = voice.say('Old speech.');
  const newer = voice.say('New speech.');
  assert.equal(calls[0].child.killed, true);
  calls[1].child.emit('exit', 0);
  await Promise.all([old, newer]);
  assert.deepEqual(calls.map(({ child }) => child.text), ['Old speech.', 'New speech.']);
});

test('a genuinely unavailable Mac voice still falls back when nobody has stopped it', async () => {
  const { calls, spawn } = processes();
  const voice = systemVoice({ platform: 'darwin', spawnImpl: spawn });
  const said = voice.say('Say this.');
  calls[0].child.emit('exit', 1);
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args.slice(0, 2), ['-v', 'Daniel']);
  assert.equal(calls[1].args.includes('-v'), false);
  calls[1].child.emit('exit', 0);
  await said;
});

function synthesis() {
  const made = [];
  const played = [];
  const speaker = createSpeaker({
    voice: { sound: (text, { signal }) => new Promise((resolve) => {
      made.push({ text, signal, resolve });
      if (signal.aborted) resolve(null);
      else signal.addEventListener('abort', () => resolve(null), { once: true });
    }) },
    play: async (bytes) => { played.push(bytes); },
    stopPlaying: () => undefined,
    system: { say: async () => assert.fail('cancelled synthesis must never become native fallback'), stop: () => undefined }
  });
  return { speaker, made, played };
}

test('stopping cancels queued prepared speech instead of leaving old synthesis ahead of the new response', async () => {
  const { speaker, made, played } = synthesis();
  speaker.prepare('Old prepared speech.');
  await tick();
  speaker.stop();
  assert.equal(made[0].signal.aborted, true);
  const newer = speaker.say('New response.');
  await tick();
  made[1].resolve({ bytes: new Uint8Array([2]), type: 'audio/wav' });
  await newer;
  assert.deepEqual(played.map((bytes) => [...bytes]), [[2]]);
});

test('a prepared first piece inherits cancellation when its spoken line is interrupted', async () => {
  const { speaker, made, played } = synthesis();
  speaker.prepare('Prepared reply.');
  await tick();
  const said = speaker.say('Prepared reply.');
  speaker.stop();
  await said;
  assert.equal(made.length, 1, 'the prepared synthesis was reused');
  assert.equal(made[0].signal.aborted, true);
  assert.deepEqual(played, []);
});

test('replacing unused prepared speech cancels it instead of blocking later synthesis', async () => {
  const { speaker, made } = synthesis();
  speaker.prepare('Old prepared reply.');
  await tick();
  speaker.prepare('New prepared reply.');
  await tick();
  assert.equal(made[0].signal.aborted, true);
  assert.equal(made[1].signal.aborted, false);
  speaker.stop();
});

async function voicePage() {
  const requested = [];
  const reports = [];
  const sounds = [];
  const tones = [];
  let receive;
  let wantTone;
  const track = { label: 'Synthetic mic', stop: () => undefined };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  class Context {
    audioWorklet = { addModule: async () => undefined };
    destination = {};
    state = 'running';
    currentTime = 0;
    createMediaStreamSource() { return { connect: () => undefined }; }
    createAnalyser() {
      const context = this;
      return { fftSize: 2048, smoothingTimeConstant: 0.8, context, connect() {}, get frequencyBinCount() { return this.fftSize / 2; }, getFloatTimeDomainData() {}, getFloatFrequencyData(into) { into.fill(-120); } };
    }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length);
      return { duration: length / rate, getChannelData: () => data };
    }
    async decodeAudioData() { return this.createBuffer(1, 2400, 24000); }
    createBufferSource() {
      const source = { paused: false, connect() {}, start(at) { this.at = at; }, stop() { this.paused = true; } };
      sounds.push(source);
      return source;
    }
    async resume() {}
    async close() {}
  }
  class Worklet { port = {}; connect() {} }
  const sandbox = vm.createContext({
    window: { jesterVoice: { audio: () => undefined, status: (report) => reports.push(report), onPlay: (callback) => { receive = callback; }, tone: (frame) => tones.push(frame), onToneWant: (callback) => { wantTone = callback; } } },
    navigator: { mediaDevices: { getUserMedia: async (constraints) => { requested.push(constraints); return stream; }, addEventListener: () => undefined } },
    AudioContext: Context, AudioWorkletNode: Worklet, Blob,
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL: () => undefined },
    // The page's timers (the orb's tone while a sound plays, the output let go 30 s after) mustn't keep the tests alive.
    setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout, setInterval: (...args) => setInterval(...args).unref(), clearInterval, createToneTracker
  });
  // voice.js is a module; its one import (the tone of a voice, for the orb) is handed to the sandbox instead.
  const source = (await readFile(new URL('../desktop/src/voice/voice.js', import.meta.url), 'utf8')).replace(/^import \{ createToneTracker \} from '\.\/tone\.js';$/m, '');
  assert.ok(!/^import /m.test(source), 'voice.js imports nothing else');
  vm.runInContext(source, sandbox);
  await tick();
  return { requested, reports, sounds, receive, tones, wantTone };
}

test('the continuous microphone requests echo cancellation while keeping other recognition processing unchanged', async () => {
  const { requested } = await voicePage();
  assert.equal(requested.length, 1);
  assert.equal(requested[0].audio.echoCancellation, true);
  assert.equal(requested[0].audio.noiseSuppression, false);
  assert.equal(requested[0].audio.autoGainControl, false);
  assert.equal(requested[0].audio.channelCount, 1);
  assert.equal(requested[0].video, false);
});

/** A 16-bit mono WAV of `seconds` of quiet at 24 kHz, as main/voice/voices.js makes them. */
const wavOf = (seconds) => wav(new Float32Array(Math.round(seconds * 24000)), 24000);

test('voice-page stop stops audio, and an old completion cannot prevent the next line from being stopped', async () => {
  const { receive, sounds, reports } = await voicePage();
  receive({ id: 1, bytes: wavOf(0.5), type: 'audio/wav' });
  await tick();
  receive({ stop: true });
  assert.equal(sounds[0].paused, true);
  assert.ok(reports.some((report) => report.ended === 1));
  receive({ id: 2, bytes: wavOf(0.5), type: 'audio/wav' });
  await tick();
  sounds[0].onended?.();
  receive({ stop: true });
  assert.equal(sounds[1].paused, true);
  assert.ok(reports.some((report) => report.ended === 2));
});

test('voice-page plays a queued piece the moment the one before it ends, on the output’s own clock', async () => {
  const { receive, sounds, reports } = await voicePage();
  receive({ id: 1, bytes: wavOf(1.5), type: 'audio/wav' });
  receive({ id: 2, bytes: wavOf(0.75), type: 'audio/wav', queued: true });
  receive({ id: 3, bytes: wavOf(2), type: 'audio/wav', queued: true });
  await tick();
  assert.deepEqual(sounds.map((sound) => sound.at), [0, 1.5, 2.25]);
  assert.equal(sounds.some((sound) => sound.paused), false);
  sounds[0].onended();
  assert.deepEqual(reports.filter((report) => 'ended' in report).map((report) => report.ended), [1]);
  // Not queued: it's said in place of what was playing and waiting.
  receive({ id: 4, bytes: wavOf(1), type: 'audio/wav' });
  await tick();
  assert.equal(sounds[1].paused && sounds[2].paused, true);
  assert.equal(sounds[3].at, 0);
});

test('the orb hears his voice while it plays, and the mic only while main says he’s listening', async () => {
  const { receive, sounds, tones, wantTone } = await voicePage();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(80);
  assert.equal(tones.length, 0, 'at rest nothing is read');
  receive({ id: 1, bytes: wavOf(1), type: 'audio/wav' });
  await tick();
  await wait(90);
  assert.ok(tones.length >= 2 && tones.every((frame) => frame.from === 'out'), 'his voice, as it plays');
  assert.equal(tones[0].bands.length, 24);
  sounds[0].onended();
  await wait(50);
  const after = tones.length;
  await wait(80);
  assert.equal(tones.length, after, 'over: nothing more');
  wantTone({ mic: true });
  await wait(90);
  assert.ok(tones.length > after && tones.slice(after).every((frame) => frame.from === 'mic'), 'the mic, once wanted');
  wantTone({ mic: false });
  await wait(50);
  const stopped = tones.length;
  await wait(80);
  assert.equal(tones.length, stopped, 'and not after');
});
