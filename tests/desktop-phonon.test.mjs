/**
 * Phonon beside Kokoro (desktop/src/main/phonon.js, voice/engine.js, voice/engines.js): a voice heard as it's made,
 * that can be dropped, stopped and paused like his other one, and Kokoro's George whenever it isn't there.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startPhonon } from '../desktop/src/main/phonon.js';
import { createSpeaker, spokenPieces } from '../desktop/src/main/speaker.js';
import { createModelFetcher, FIRST_SET, MODEL_FILES, modelPath, modelsAt } from '../desktop/src/main/speech/model-fetch.js';
import { createEngines } from '../desktop/src/main/voice/engines.js';
import { createParts } from '../desktop/src/main/voice/parts.js';
import { DEFAULT_VOICE, PHONON_VOICES, phononInstalled, trimmed, voiceChosen, voiceNamed, VOICES, wav } from '../desktop/src/main/voice/voices.js';
import { createRemoteVoice, createWebGateway } from '../desktop/src/main/web-gateway.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const ticks = async (count = 6) => {
  for (let n = 0; n < count; n += 1) await tick();
};
const RATE = 24000;
/** So many seconds of one level: which part it was can be read back from it. */
const level = (seconds, value) => wav(new Float32Array(Math.round(seconds * RATE)).fill(value), RATE);
const part = (seconds, value) => ({ bytes: level(seconds, value), seconds });
const lasts = (bytes) => (bytes.length - 44) / 2 / RATE;
const levelOf = (bytes, at = 0) => Math.round((new DataView(bytes.buffer, bytes.byteOffset).getInt16(44 + 2 * Math.round(at * RATE), true) / 32767) * 10) / 10;

function fakeService() {
  const children = [];
  const fork = (file) => {
    const handlers = {};
    const child = { file, sent: [], killed: false, postMessage: (message) => child.sent.push(message), on: (name, handler) => (handlers[name] = handler), kill: () => (child.killed = true), tell: (message) => handlers.message(message), exit: (code) => handlers.exit(code) };
    children.push(child);
    return child;
  };
  return { fork, children };
}

test('a sound’s parts are given as they come, from wherever is asked, and joined are the whole of it', async () => {
  const parts = createParts();
  parts.add(part(0.2, 0.1));
  const all = [];
  const reading = (async () => {
    for await (const each of parts.from(0)) all.push(levelOf(each.bytes));
  })();
  await ticks();
  assert.deepEqual(all, [0.1]);
  parts.add(part(0.3, 0.2));
  await ticks();
  assert.deepEqual(all, [0.1, 0.2]);
  assert.equal(parts.over, false);
  parts.end();
  parts.add(part(1, 0.9));
  await reading;
  assert.deepEqual(all, [0.1, 0.2]);
  assert.equal(parts.seconds, 0.5);
  assert.ok(Math.abs(lasts(parts.joined()) - 0.5) < 0.001);
  assert.deepEqual([levelOf(parts.joined(), 0.1), levelOf(parts.joined(), 0.4)], [0.1, 0.2]);

  const broken = createParts();
  broken.add(part(0.1, 0.1));
  broken.end(new Error('stopped'));
  await assert.rejects(async () => {
    for await (const each of broken.from(0)) assert.ok(each);
  }, /stopped/);
});

test('Phonon’s first part is his sound, and the rest follow it; asked for whole, it’s whole', async () => {
  const service = fakeService();
  const phonon = startPhonon({ fork: service.fork, voice: () => 'phonon-hugh', installed: () => true, dir: '/models/phonon' });
  const asked = phonon.sound('Good evening.', { stream: true, tight: true, speed: 1.1 });
  const [child] = service.children;
  assert.match(child.file, /phonon-service\.js$/);
  // Another pace is nothing it can do, so it isn't sent one.
  assert.deepEqual(child.sent, [{ type: 'start', dir: '/models/phonon' }, { type: 'say', id: 1, text: 'Good evening.', voice: 'YyKcxPG7iIgS3jsK.safetensors', tight: true, stream: true }]);
  child.tell({ type: 'part', id: 1, bytes: level(0.2, 0.1), mime: 'audio/wav', seconds: 0.2 });
  const sound = await asked;
  assert.equal(sound.bytes, null);
  assert.equal(sound.parts.over, false);
  child.tell({ type: 'part', id: 1, bytes: level(0.8, 0.2), mime: 'audio/wav', seconds: 0.8 });
  child.tell({ type: 'sound', id: 1, bytes: null, mime: 'audio/wav', seconds: 1, tookMs: 120 });
  assert.equal(sound.parts.over, true);
  assert.equal(sound.parts.seconds, 1);

  // Another of its voices needs nothing loaded again.
  const whole = phonon.sound('Hello.', { voice: 'phonon-teddy' });
  assert.equal(service.children.length, 1);
  assert.deepEqual(child.sent.at(-1), { type: 'say', id: 2, text: 'Hello.', voice: 'Zn7g6NxLqXlJb7Qi.safetensors' });
  child.tell({ type: 'sound', id: 2, bytes: level(0.5, 0.3), mime: 'audio/wav', seconds: 0.5, tookMs: 60 });
  assert.equal((await whole).seconds, 0.5);
  phonon.stop();
  assert.equal(child.killed, true);
});

test('dropped part-way, the making stops and so do its parts; dying part-way, that’s known', async () => {
  const service = fakeService();
  const phonon = startPhonon({ fork: service.fork, installed: () => true, dir: '/m' });
  const stop = new AbortController();
  const asked = phonon.sound('A long story.', { stream: true, signal: stop.signal });
  const [child] = service.children;
  child.tell({ type: 'part', id: 1, bytes: level(0.2, 0.1), mime: 'audio/wav', seconds: 0.2 });
  const { parts } = await asked;
  stop.abort();
  assert.deepEqual(child.sent.at(-1), { type: 'drop', id: 1 });
  assert.equal(parts.over, true);
  // Sent before the drop got there: nobody's waiting for it.
  child.tell({ type: 'part', id: 1, bytes: level(0.2, 0.2), mime: 'audio/wav', seconds: 0.2 });
  assert.equal(parts.list.length, 1);

  const next = phonon.sound('Another.', { stream: true });
  child.tell({ type: 'part', id: 2, bytes: level(0.2, 0.1), mime: 'audio/wav', seconds: 0.2 });
  const second = (await next).parts;
  child.exit(1);
  await assert.rejects(async () => {
    for await (const each of second.from(0)) assert.ok(each);
  }, /stopped/);
});

/** An engine that says what it was asked for. */
const engine = (name, { state = 'ready', fails = false } = {}) => {
  const asked = [];
  return { asked, state, loaded: false, warm: (voice) => void asked.push(`warm ${voice}`), stop: () => void asked.push('stop'), sound: async (text, { voice } = {}) => {
    asked.push(voice);
    if (fails) throw new Error('no-sound');
    return { bytes: new Uint8Array([1]), type: 'audio/wav', seconds: 1, tookMs: 1, by: name };
  } };
};

test('each voice is made by its own engine, and without Phonon he’s George, never silent', async () => {
  let voice = 'lewis';
  const kokoro = engine('kokoro');
  const phonon = engine('phonon');
  const his = createEngines({ kokoro, phonon, voice: () => voice });
  assert.equal((await his.sound('Hi.')).by, 'kokoro');
  assert.equal(his.streams, false);
  voice = 'phonon-edwin';
  assert.equal((await his.sound('Hi.')).by, 'phonon');
  assert.equal(his.streams, true);
  // A server's voice, made here: the one it names, whatever this computer's is.
  assert.equal((await his.sound('Hi.', { voice: 'george' })).by, 'kokoro');
  his.warm();
  assert.deepEqual([kokoro.asked, phonon.asked], [['lewis', 'george'], ['phonon-edwin', 'warm phonon-edwin']]);

  for (const away of ['missing', 'resting']) {
    const george = engine('kokoro');
    const without = createEngines({ kokoro: george, phonon: engine('phonon', { state: away }), voice: () => voice });
    assert.equal((await without.sound('Hi.')).by, 'kokoro', away);
    without.warm();
    assert.deepEqual(george.asked, ['george', 'warm george'], away);
    assert.equal(without.streams, false, away);
    assert.equal(without.state, 'ready', away);
  }

  const george = engine('kokoro');
  const failing = createEngines({ kokoro: george, phonon: engine('phonon', { fails: true }), voice: () => voice });
  assert.equal((await failing.sound('Hi.')).by, 'kokoro');
  assert.deepEqual(george.asked, ['george']);
  // Dropped, not failed: nobody wants George to say it either.
  const dropped = createEngines({ kokoro: george, phonon: { ...engine('phonon'), sound: async () => null }, voice: () => voice });
  assert.equal(await dropped.sound('Hi.', { signal: AbortSignal.abort() }), null);
  assert.deepEqual(george.asked, ['george']);
});

test('on a server a line is made whole, for whoever’s listening down the line', async () => {
  const asked = [];
  const remote = createRemoteVoice({ voiceMadeThere: false, warmVoice: () => undefined }, { streams: true, sound: async (text, options) => (asked.push(options), { bytes: level(0.2, 0.1), type: 'audio/wav', seconds: 0.2 }) }, { voice: () => 'phonon-reuben' });
  const speaker = createSpeaker({ voice: remote, play: async () => undefined, stopPlaying: () => undefined, system: { say: async () => undefined, stop: () => undefined } });
  await speaker.say('Good evening.');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].stream, undefined);
});

/** A speaker with a voice made in parts, and a player with a clock. `made[n]` is each piece's parts, to add to. */
function studio({ whole = (text) => ({ bytes: level(0.5, 0.7), type: 'audio/wav', seconds: 0.5, tookMs: 5, text }) } = {}) {
  let time = 0;
  const made = [];
  const said = [];
  const dropped = [];
  const heard = [];
  let playing = [];
  const speaker = createSpeaker({
    voice: { streams: true, sound: async (text, { signal, stream }) => {
      if (!stream) return whole(text);
      const parts = createParts();
      signal.addEventListener('abort', () => {
        if (!parts.over) dropped.push(text);
        parts.end();
      }, { once: true });
      made.push(parts);
      said.push(text);
      parts.add(part(0.2, 0.1));
      return { parts, bytes: null, type: 'audio/wav', seconds: 0, tookMs: 0 };
    } },
    play: (bytes, type, { queued }) => new Promise((resolve, reject) => {
      heard.push({ level: levelOf(bytes), seconds: Math.round(lasts(bytes) * 100) / 100, queued });
      playing.push({ resolve, reject });
    }),
    stopPlaying: () => {
      playing.forEach(({ resolve }) => resolve());
      playing = [];
      heard.push('quiet');
    },
    system: { say: async (text) => void heard.push(`computer: ${text}`), stop: () => undefined },
    now: () => time
  });
  return { speaker, made, said, dropped, heard, pass: (ms) => (time += ms), fail: () => playing.shift().reject(new Error('no sound came out')), done: async () => {
    playing.shift()?.resolve();
    await ticks();
  } };
}

test('a line’s heard from its first part, each one queued behind the last, and a sentence isn’t cut to be heard sooner', async () => {
  const long = 'Dynamic programming is a way of solving a big problem by breaking it into smaller ones that overlap, and keeping what you found.';
  assert.ok(spokenPieces(long, { timing: { makeMs: 30, sayMs: 60 } }).length > 1);
  assert.deepEqual(spokenPieces(long, { timing: { makeMs: 30, sayMs: 60 }, streamed: true }), [long]);

  const { speaker, made, said, heard, done } = studio();
  let over = false;
  const saying = speaker.say(`${long} Shall I go on?`).then(() => (over = true));
  await ticks();
  assert.deepEqual(heard, [{ level: 0.1, seconds: 0.2, queued: false }]);
  made[0].add(part(0.8, 0.2));
  await ticks();
  assert.deepEqual(heard[1], { level: 0.2, seconds: 0.8, queued: true });
  made[0].end();
  await done();
  await done();
  assert.deepEqual(said, [long, 'Shall I go on?']);
  made[1].end();
  await ticks();
  assert.equal(heard.at(-1).queued, true);
  assert.equal(over, false);
  await done();
  await saying;
});

test('stopped, no part made after is played, and the line’s over at once', async () => {
  const { speaker, made, heard } = studio();
  const saying = speaker.say('A long story about a lighthouse.');
  await ticks();
  speaker.stop();
  await saying;
  made[0].add(part(0.8, 0.2));
  await ticks();
  assert.deepEqual(heard.map((each) => each.level ?? each), [0.1, 'quiet']);
});

test('paused while it’s still being made, he goes on from where he was, with what was made meanwhile and what’s still to come', async () => {
  const { speaker, made, said, heard, pass, done } = studio();
  const saying = speaker.say('A long story about a lighthouse.');
  await ticks();
  made[0].add(part(0.8, 0.2));
  await ticks();
  pass(500);
  assert.ok(speaker.heard() > 0 && speaker.heard() < 0.5, String(speaker.heard()));
  assert.equal(speaker.pause(), true);
  assert.equal(heard.at(-1), 'quiet');
  // Made while he's quiet: kept, and not heard.
  made[0].add(part(0.8, 0.3));
  await ticks();
  assert.equal(heard.at(-1), 'quiet');
  speaker.resume();
  await ticks();
  // No quiet to go on from in it: from its start, in one, and the part still to come behind that.
  assert.deepEqual(heard.at(-1), { level: 0.1, seconds: 1.8, queued: false });
  made[0].add(part(0.4, 0.4));
  made[0].end();
  await ticks();
  assert.deepEqual(heard.at(-1), { level: 0.4, seconds: 0.4, queued: true });
  assert.equal(said.length, 1);
  await done();
  await done();
  await saying;
});

test('the making breaking off part-way, that sentence is said again whole, and only failing twice is it the computer’s', async () => {
  const { speaker, made, heard, done } = studio();
  const saying = speaker.say('A long story about a lighthouse. And one more.');
  await ticks();
  made[0].end(new Error('The voice stopped'));
  await ticks();
  // His other voice's now, or this one's come back (engines.js): from the start of the sentence, and on with the next.
  assert.deepEqual(heard.slice(1, 3), ['quiet', { level: 0.7, seconds: 0.5, queued: false }]);
  made[1]?.end();
  await done();
  await done();
  await saying;
  assert.ok(!heard.some((each) => String(each).startsWith('computer')), JSON.stringify(heard));

  const gone = studio({ whole: () => null });
  const last = gone.speaker.say('A long story about a lighthouse.');
  await ticks();
  gone.made[0].end(new Error('The voice stopped'));
  await last;
  assert.equal(gone.heard.at(-1), 'computer: A long story about a lighthouse.');
});

test('a line made ahead is dropped with the line it’s for, though its first part has come, and one that takes its place isn’t mixed with it', async () => {
  const { speaker, made, dropped, heard } = studio();
  speaker.prepare('A long story about a lighthouse.');
  await ticks();
  const first = speaker.say('A long story about a lighthouse.');
  await ticks();
  const second = speaker.say('Never mind that.');
  await first;
  assert.deepEqual(dropped, ['A long story about a lighthouse.']);
  made[0].add(part(0.8, 0.2));
  made[1].add(part(0.8, 0.9));
  await ticks();
  assert.deepEqual(heard.map((each) => each.level), [0.1, 0.1, 0.9]);
  speaker.stop();
  await second;
  assert.deepEqual(dropped, ['A long story about a lighthouse.', 'Never mind that.']);
});

test('to his iPhone app he’s George in every piece, made there or here', async () => {
  const asked = [];
  let there = true;
  const gateway = { get voiceMadeThere() { return there; }, voiceMaker: 'page:1', voiceFor: (voice) => voiceNamed(voice).id, make: async (text, { voice }) => (asked.push(`there ${voice}`), null) };
  const remote = createRemoteVoice(gateway, { sound: async (text, { voice }) => (asked.push(`here ${voice}`), { bytes: level(0.1, 0.1), seconds: 0.1 }) }, { voice: () => 'phonon-hugh' });
  await remote.sound('Hello.');
  there = false;
  await remote.sound('Hello.');
  assert.deepEqual(asked, ['there george', 'here george', 'here george']);
});

test('made on a linked Mac, a second pause in a sentence is told from where the Mac took it up', async () => {
  let time = 0;
  const plays = [];
  let quiet = () => undefined;
  const speaker = createSpeaker({
    voice: { keeps: () => true, sound: async () => ({ made: 1, bytes: null, type: 'audio/wav', seconds: 12, tookMs: 5 }) },
    play: (bytes, type, options) => new Promise((resolve) => {
      quiet = resolve;
      plays.push(options.near);
      options.onFrom?.(6.5);
    }),
    stopPlaying: () => quiet(),
    system: { say: async () => undefined, stop: () => undefined },
    now: () => time
  });
  void speaker.say('One very long sentence indeed.');
  await ticks();
  for (const ms of [8000, 1500]) {
    time += ms;
    speaker.pause();
    speaker.resume();
    await ticks();
  }
  // The Mac went back to 6.5 s, the start of that phrase, and a second and a half on is 8.
  assert.deepEqual(plays, [undefined, 8, 8]);
  speaker.stop();
});

test('Settings has seven of Phonon’s, British men’s, beside Kokoro’s, and George is still who he is', () => {
  assert.equal(DEFAULT_VOICE, 'george');
  assert.equal(voiceChosen(undefined).id, 'george');
  assert.equal(voiceChosen('phonon-gone').id, 'george');
  assert.equal(voiceChosen('phonon-hugh').name, 'Hugh');
  // To what knows only Kokoro's, one of Phonon's is George.
  assert.equal(voiceNamed('phonon-hugh').id, 'george');
  assert.equal(PHONON_VOICES.length, 7);
  assert.ok(PHONON_VOICES.every((voice) => /^British, male/.test(voice.about)));
  assert.equal(new Set([...VOICES, ...PHONON_VOICES].map((voice) => voice.id)).size, VOICES.length + 7);
  const files = MODEL_FILES.phonon.files.map(({ file }) => file);
  for (const voice of PHONON_VOICES) assert.ok(files.includes(voice.file), voice.id);
  assert.ok(MODEL_FILES.phonon.files.every(({ release, size, sha256 }) => /\/resolve\/[0-9a-f]{40}\//.test(release) && size > 0 && /^[0-9a-f]{64}$/.test(sha256)));
  assert.ok(!FIRST_SET.includes('phonon'));
});

test('a part-way part keeps the quiet at its start; only a line’s first loses it', () => {
  const samples = new Float32Array(RATE);
  samples.fill(0.5, RATE / 2);
  assert.ok(trimmed(samples, RATE).length < samples.length * 0.6);
  assert.equal(trimmed(samples, RATE, false, { lead: false }).length, samples.length);
});

test('Phonon’s files go into a folder that’s there only once they all are, and carry on after a break', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-phonon-'));
  const mirror = modelsAt('https://models.test/').phonon;
  assert.ok(mirror.files.every(({ release, sha256 }) => release === 'https://models.test/' && !sha256));
  const asked = [];
  let down = mirror.files[3].file;
  const fetchImpl = async (url) => {
    const file = path.basename(url);
    asked.push(file);
    return file === down ? new Response('no', { status: 503 }) : new Response(`the ${file}`, { status: 200 });
  };
  const fetcher = createModelFetcher({ dir, fetchImpl, models: { phonon: mirror }, retryMs: [] });
  await fetcher.want(['phonon']).done;
  assert.ok(fetcher.state().error);
  assert.equal(fetcher.has('phonon'), false);
  assert.equal(phononInstalled(dir), false);
  down = '';
  asked.length = 0;
  await fetcher.want(['phonon']).done;
  // The three that came aren't fetched again.
  assert.deepEqual(asked, mirror.files.slice(3).map(({ file }) => file));
  assert.equal(fetcher.has('phonon'), true);
  assert.equal(phononInstalled(dir), true);
  assert.deepEqual(fs.readdirSync(modelPath('phonon', dir)).sort(), mirror.files.map(({ file }) => file).sort());
  assert.deepEqual(fs.readdirSync(dir), ['phonon-31m-en']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file that isn’t the one that was pinned is no part of it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-phonon-'));
  const fetcher = createModelFetcher({ dir, fetchImpl: async () => new Response('something else', { status: 200 }), models: { phonon: MODEL_FILES.phonon }, retryMs: [] });
  await fetcher.want(['phonon']).done;
  assert.ok(fetcher.state().error);
  assert.equal(phononInstalled(dir), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the server knows his iPhone app by what it calls itself; a Mac or a browser has the voice that’s chosen', async (t) => {
  const { WebSocket } = await import('../desktop/node_modules/ws/wrapper.mjs');
  const gateway = createWebGateway({ key: 'phonon-test-key-that-is-long-enough-to-be-one', port: 0, onMessage: async () => null, onStorage: async () => null });
  const port = await gateway.ready;
  const open = [];
  t.after(() => {
    open.forEach((socket) => socket.close());
    gateway.close();
  });
  assert.equal(gateway.voiceFor('phonon-hugh'), 'phonon-hugh');
  for (const [agent, wanted] of [['Mozilla/5.0 (iPhone) JesterPhone/0.1.0', 'george'], ['Mozilla/5.0 (Macintosh) Safari', 'phonon-hugh']]) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/socket`, { headers: { Authorization: 'Bearer phonon-test-key-that-is-long-enough-to-be-one', 'User-Agent': agent } });
    open.push(socket);
    await new Promise((resolve) => socket.on('open', resolve));
    const before = gateway.voiceClient;
    socket.send(JSON.stringify({ t: 'hello', role: 'page', device: { id: `d${open.length}` } }));
    socket.send(JSON.stringify({ t: 'voice-claim' }));
    while (gateway.voiceClient === before) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(gateway.voiceFor('phonon-hugh'), wanted, agent);
    assert.equal(gateway.voiceFor('lewis'), 'lewis');
  }
});
