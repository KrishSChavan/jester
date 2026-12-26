import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { judged, scored, worthLearning } from '../desktop/src/main/voiceprint.js';
import { addressed, named, wakesEarly } from '../desktop/src/main/wake.js';
import { wholeCommand } from '../desktop/src/main/early-act.js';
import {
  cleanWhisper, cloudHearingConfig, createCloudHearing, distrust, encodeWav, FOLLOW_MS, GROQ_MODEL, GROQ_TRANSCRIBE_URL, PER_MINUTE,
  promptOf, staysHere, TIMEOUT_MS
, withHisName } from '../desktop/src/main/speech/cloud-stt.js';

const RATE = 16000;
const WINDOW = 512;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const SAID = 'Jester, what is the weather like in Boston tomorrow';
const local = (text = SAID) => ({ text, decodeMs: 40 });
const config = { key: 'gsk_test', language: 'en', prompt: 'Jester.' };

/** A Groq that answers `text` (or `status`), and keeps what it was asked. */
function fakeGroq({ text = 'Jester, what is the weather like in Boston tomorrow?', status = 200, retryAfter = null, delayMs = 0, never = false } = {}) {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url, init });
    if (never) {
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    }
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => (name.toLowerCase() === 'retry-after' && retryAfter !== null ? String(retryAfter) : null) },
      json: async () => ({ text })
    };
  };
  return { fetch, asked };
}

test('a clip becomes a 16 kHz mono 16-bit WAV, clipped to range', () => {
  const wav = encodeWav(Float32Array.from([0, 0.5, -0.5, 2, -2]));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1, 'PCM');
  assert.equal(wav.readUInt16LE(22), 1, 'mono');
  assert.equal(wav.readUInt32LE(24), RATE);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 10);
  assert.equal(wav.length, 54);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => wav.readInt16LE(44 + i * 2)), [0, 16384, -16384, 32767, -32768]);
  // Measured: ten seconds of speech, encoded.
  const ten = new Float32Array(RATE * 10).map((_, i) => Math.sin(i / 7) * 0.3);
  const started = performance.now();
  const big = encodeWav(ten);
  const took = performance.now() - started;
  assert.equal(big.length, 44 + RATE * 10 * 2);
  assert.ok(took < 200, `encoding 10 s took ${took.toFixed(1)} ms`);
});

test("Whisper's noise tags are taken out; nothing but tags is nothing", () => {
  assert.equal(cleanWhisper('[BLANK_AUDIO]'), '');
  assert.equal(cleanWhisper(' (coughs) Open my  notes *laughs* ♪'), 'Open my notes');
  assert.equal(cleanWhisper('♪ ♪'), '');
  assert.equal(cleanWhisper(undefined), '');
});

test('commands he knows, answers and a word or two stay here; what goes to his model is sent', () => {
  for (const said of ['next song', 'volume up', 'pause the music', 'next song, Jester', 'turn the volume to fifty percent', 'scroll down a bit', 'skip this song']) {
    assert.ok(staysHere(said), `${said} should stay here`);
  }
  for (const said of ['yes', 'Yes please.', 'no thanks', 'go ahead']) assert.equal(staysHere(said), 'an answer', said);
  assert.equal(staysHere(''), 'nothing heard');
  assert.equal(staysHere('Krish'), 'a word or two');
  assert.equal(staysHere(SAID), '');
  assert.equal(staysHere('reply to Sam on Slack that I am running late'), '');
});

test("Whisper's words give way when they look made up, run on, or lose his name", () => {
  assert.equal(distrust('Thank you.', SAID), 'made up');
  assert.equal(distrust('Thank you.', 'thank you'), '');
  assert.equal(distrust('one two three four five six seven eight nine ten eleven twelve thirteen fourteen', 'open my notes'), 'much longer');
  assert.equal(distrust('Chess, what time is it in Tokyo', 'Jester, what time is it in Tokyo'), 'lost his name');
  assert.equal(distrust('Jester, what time is it in Tokyo?', 'Jester what time is it in tokio'), '');
  assert.equal(distrust('', SAID), 'nothing written');
});

test('on only with a Groq key, unless turned off; English unless a language is set', () => {
  assert.equal(cloudHearingConfig({ settings: {}, connections: [] }), null);
  assert.equal(cloudHearingConfig({ settings: {}, connections: [{ provider: 'anthropic', key: 'sk-ant' }, { provider: 'groq', key: '' }] }), null);
  const on = cloudHearingConfig({ settings: {}, connections: [{ provider: 'openai', key: 'sk' }, { provider: 'groq', key: ' gsk_1 ' }] });
  assert.deepEqual(on, { key: 'gsk_1', language: 'en', prompt: 'Jester.' });
  assert.equal(cloudHearingConfig({ settings: { cloudHearing: false }, connections: [{ provider: 'groq', key: 'gsk_1' }] }), null);
  assert.equal(cloudHearingConfig({ settings: { speechLanguage: 'fr' }, connections: [{ provider: 'groq', key: 'gsk_1' }] }).language, 'fr');
  assert.equal(cloudHearingConfig({ settings: { speechLanguage: 'french!' }, connections: [{ provider: 'groq', key: 'gsk_1' }] }).language, 'en');
  assert.equal(promptOf(['Spotify', 'Jester', '']), 'Jester, Spotify.');
  assert.ok(promptOf(Array.from({ length: 200 }, (_, i) => `Name${i}`)).length <= 401);
});

test("Groq's words, asked the right way, for the user's own voice said to him", async () => {
  const groq = fakeGroq();
  const lines = [];
  const hearing = createCloudHearing({ fetch: groq.fetch, log: (line) => lines.push(line) });
  hearing.configure(config);
  const got = await hearing.words(new Float32Array(RATE), local(), { named: true });
  assert.equal(got.heardBy, 'groq');
  assert.equal(got.text, 'Jester, what is the weather like in Boston tomorrow?');
  assert.equal(got.decodeMs, 40);
  assert.equal(groq.asked.length, 1);
  const [{ url, init }] = groq.asked;
  assert.equal(url, GROQ_TRANSCRIBE_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer gsk_test');
  assert.equal(init.body.get('model'), GROQ_MODEL);
  assert.equal(init.body.get('language'), 'en');
  assert.equal(init.body.get('prompt'), 'Jester.');
  assert.equal(init.body.get('temperature'), '0');
  const file = init.body.get('file');
  assert.equal(file.type, 'audio/wav');
  assert.equal(file.size, 44 + RATE * 2);
  assert.match(lines.at(-1), /^hearing: Groq Whisper, \d+ ms, different from here$/);
  assert.ok(!lines.some((line) => line.includes('Boston')), 'the words are never logged');
});

test("what isn't said to him stays here: no name, and he hasn't spoken lately", async () => {
  const groq = fakeGroq();
  const hearing = createCloudHearing({ fetch: groq.fetch });
  hearing.configure(config);
  const toFriend = await hearing.words(new Float32Array(RATE), local('did you see the game last night'), { named: false, quietMs: FOLLOW_MS + 1 });
  assert.equal(toFriend.heardBy, 'here');
  assert.equal(toFriend.why, 'not said to him');
  assert.equal(groq.asked.length, 0);
  // A follow-up, a few seconds after he answered: sent.
  const followUp = await hearing.words(new Float32Array(RATE), local('and what about the day after that'), { quietMs: 4000 });
  assert.equal(followUp.heardBy, 'groq');
  assert.equal(groq.asked.length, 1);
  // Off: nothing sent.
  hearing.configure(null);
  assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).why, 'off');
  assert.equal(groq.asked.length, 1);
});

test(`too slow: the words heard here after ${TIMEOUT_MS} ms, and two failures running rest Groq`, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const groq = fakeGroq({ never: true });
  const lines = [];
  const hearing = createCloudHearing({ fetch: groq.fetch, log: (line) => lines.push(line) });
  hearing.configure(config);
  const pending = hearing.words(new Float32Array(RATE), local(), { named: true });
  await flush();
  t.mock.timers.tick(TIMEOUT_MS - 1);
  let settled = false;
  pending.then(() => (settled = true));
  await flush();
  assert.equal(settled, false, 'still waiting a millisecond before the timeout');
  t.mock.timers.tick(1);
  const got = await pending;
  assert.equal(got.heardBy, 'here');
  assert.equal(got.text, SAID);
  assert.equal(got.why, 'too slow');
  assert.equal(got.cloudMs, TIMEOUT_MS);
  // A second, and Groq is left alone for a while: the next isn't sent and costs no wait.
  const second = hearing.words(new Float32Array(RATE), local(), { named: true });
  await flush();
  t.mock.timers.tick(TIMEOUT_MS);
  await second;
  assert.ok(lines.some((line) => /Groq resting 60 s \(failing\)/.test(line)));
  const third = await hearing.words(new Float32Array(RATE), local(), { named: true });
  assert.equal(third.why, 'Groq resting');
  assert.equal(groq.asked.length, 2);
  t.mock.timers.tick(60_000);
  hearing.words(new Float32Array(RATE), local(), { named: true });
  await flush();
  assert.equal(groq.asked.length, 3, 'tried again once the rest is over');
});

test('a 429 rests Groq for its Retry-After; a refused key for ten minutes; other errors fall back at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  let groq = fakeGroq({ status: 429, retryAfter: 7 });
  let hearing = createCloudHearing({ fetch: (...args) => groq.fetch(...args) });
  hearing.configure(config);
  const limited = await hearing.words(new Float32Array(RATE), local(), { named: true });
  assert.equal(limited.heardBy, 'here');
  assert.equal(limited.why, 'Groq said 429');
  assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).why, 'Groq resting');
  t.mock.timers.tick(7000);
  groq = fakeGroq();
  assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).heardBy, 'groq');

  groq = fakeGroq({ status: 401 });
  hearing = createCloudHearing({ fetch: (...args) => groq.fetch(...args) });
  hearing.configure(config);
  await hearing.words(new Float32Array(RATE), local(), { named: true });
  t.mock.timers.tick(9 * 60_000);
  assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).why, 'Groq resting');
  // A new key is tried at once.
  hearing.configure({ ...config, key: 'gsk_new' });
  groq = fakeGroq();
  assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).heardBy, 'groq');

  groq = fakeGroq({ status: 400 });
  hearing = createCloudHearing({ fetch: (...args) => groq.fetch(...args) });
  hearing.configure(config);
  for (let i = 0; i < 3; i += 1) assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).why, 'Groq said 400');
  assert.equal(groq.asked.length, 3, 'a bad clip never rests Groq');
});

test(`no more than ${PER_MINUTE} a minute go to Groq's free plan`, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const groq = fakeGroq();
  const hearing = createCloudHearing({ fetch: groq.fetch });
  hearing.configure(config);
  const by = [];
  for (let i = 0; i < PER_MINUTE + 2; i += 1) by.push((await hearing.words(new Float32Array(RATE), local(), { named: true })).heardBy);
  assert.equal(by.filter((way) => way === 'groq').length, PER_MINUTE);
  assert.deepEqual(by.slice(-2), ['here', 'here']);
  t.mock.timers.tick(60_001);
  assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).heardBy, 'groq');
});

test("made-up words keep the recognizer's; quick ones never wait", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const made = fakeGroq({ text: 'Thank you.' });
  let hearing = createCloudHearing({ fetch: made.fetch });
  hearing.configure(config);
  assert.equal((await hearing.words(new Float32Array(RATE), local(), { named: true })).text, SAID);
  // Answered in 400 ms on the clock: Groq's words, and it says how long.
  const slowish = fakeGroq({ delayMs: 400 });
  hearing = createCloudHearing({ fetch: slowish.fetch });
  hearing.configure(config);
  const pending = hearing.words(new Float32Array(RATE), local(), { named: true });
  await flush();
  t.mock.timers.tick(400);
  const got = await pending;
  assert.equal(got.heardBy, 'groq');
  assert.equal(got.cloudMs, 400);
  // "Next song": the recognizer's, with no request at all.
  const quick = await hearing.words(new Float32Array(RATE), local('next song'), { named: true });
  assert.equal(quick.heardBy, 'here');
  assert.equal(quick.why, 'a command he knows');
  assert.equal(slowish.asked.length, 1);
});

// The real speech service, run as tests/desktop-speech.test.mjs runs it, with clearer hearing given a fake Groq.
async function service({ voice, groq, decode = async () => ({ text: 'Jester, what is the weather like in Boston tomorrow' }), hearing = {} }) {
  let receive;
  let time = 100000;
  const messages = [];
  class Vad {
    constructor({ sileroVad }) { this.config = sileroVad; this.reset(); }
    reset() { this.detected = false; this.voiced = 0; this.quiet = 0; this.segments = 0; }
    acceptWaveform(samples) {
      if (samples[0] > this.config.threshold) {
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
    createStream() { const stream = { acceptWaveform({ samples } = {}) { stream.samples = samples; } }; return stream; }
    decodeAsync(stream) { return decode(stream); }
  }
  class SpeakerEmbeddingExtractor {
    createStream() { return { acceptWaveform() {}, inputFinished() {} }; }
    isReady() { return true; }
    compute() { return Float32Array.from(voice); }
  }
  // Whatever else the service has come to need from its own folder, given as it is.
  const extra = {};
  if (fs.existsSync(new URL('../desktop/src/main/speech/room.js', import.meta.url))) extra.createRoom = (await import('../desktop/src/main/speech/room.js')).createRoom;
  const source = fs.readFileSync(new URL('../desktop/src/main/speech/service.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace('import.meta.url', "'file:///speech/service.js'");
  vm.runInNewContext(source, {
    fs: { existsSync: () => true }, path: {},
    createRequire: () => () => ({ Vad, OfflineRecognizer, SpeakerEmbeddingExtractor }),
    judged, scored, worthLearning, named, wakesEarly, ...extra,
    createCloudHearing: (deps) => createCloudHearing({ ...deps, ...hearing, fetch: groq.fetch }),
    modelDir: () => '', SPEECH_MODELS: { fake: { kind: 'offline', config: () => ({}) } }, VAD_MODEL: '', VOICE_MODEL: '',
    process: { env: {}, parentPort: { postMessage: (message) => messages.push(message), on: (_name, fn) => { receive = fn; } } },
    performance: { now: () => time }, Date: { now: () => time }, Float32Array, AbortController, console: { ...console, error: () => undefined }
  });
  const post = (data) => receive({ data });
  return {
    messages,
    post,
    async feed(seconds, level = 0.7) {
      for (let frames = Math.round((seconds * RATE) / WINDOW); frames > 0; frames--) {
        time += (WINDOW / RATE) * 1000;
        await post({ type: 'audio', samples: new Float32Array(WINDOW).fill(level) });
      }
      for (let i = 0; i < 10; i += 1) await flush();
    }
  };
}

async function said(s) {
  await s.post({ type: 'start', model: 'fake' });
  await s.post({ type: 'cloud', config });
  await s.post({ type: 'voiceprint', print: [1, 0] });
  await s.post({ type: 'listen' });
  await s.feed(2);
  await s.feed(0.8, 0);
}

test("in the speech service: the user's voice is written by Groq, once, and early and heard agree", async () => {
  const groq = fakeGroq();
  const s = await service({ voice: [1, 0], groq });
  await said(s);
  const heard = s.messages.filter((m) => m.type === 'heard');
  assert.equal(heard.length, 1);
  assert.equal(heard[0].text, 'Jester, what is the weather like in Boston tomorrow?');
  const early = s.messages.find((m) => m.type === 'early');
  assert.equal(early?.text, heard[0].text, 'what was begun at the pause is the same words');
  assert.equal(groq.asked.length, 1, 'read at the pause, and not again at the end');
});

test("in the speech service: a stranger's voice, a maybe, teaching, and no voiceprint never reach Groq", async () => {
  for (const [voice, setup] of [[[0, 1], null], [[0.42, 0.9], null], [[1, 0], { type: 'teaching', on: true }], [[1, 0], 'no print']]) {
    const groq = fakeGroq();
    const s = await service({ voice, groq });
    await s.post({ type: 'start', model: 'fake' });
    await s.post({ type: 'cloud', config });
    if (setup !== 'no print') await s.post({ type: 'voiceprint', print: [1, 0] });
    if (setup && setup !== 'no print') await s.post(setup);
    await s.post({ type: 'listen' });
    await s.feed(2);
    await s.feed(0.8, 0);
    assert.ok(s.messages.some((m) => m.type === 'heard' || m.type === 'stranger'), 'the utterance was over and told');
    assert.equal(groq.asked.length, 0, `nothing sent for ${JSON.stringify(voice)} ${JSON.stringify(setup)}`);
  }
});

test('in the speech service: turned off, or a known command, nothing is sent', async () => {
  const groq = fakeGroq();
  const s = await service({ voice: [1, 0], groq });
  await s.post({ type: 'start', model: 'fake' });
  await s.post({ type: 'cloud', config });
  await s.post({ type: 'cloud', config: null });
  await s.post({ type: 'voiceprint', print: [1, 0] });
  await s.post({ type: 'listen' });
  await s.feed(2);
  await s.feed(0.8, 0);
  assert.equal(s.messages.filter((m) => m.type === 'heard').length, 1);
  assert.equal(groq.asked.length, 0);
  const command = await service({ voice: [1, 0], groq, decode: async () => ({ text: 'Jester next song' }) });
  await said(command);
  assert.equal(command.messages.find((m) => m.type === 'heard')?.text, 'Jester next song');
  assert.equal(groq.asked.length, 0);
});

// Review, 2026-12-17: what's taken at the short pause never waits on Groq; Groq's wait never holds the recognizer; a
// request said with pauses in it isn't sent once a pause.

test('a quick command opening with any word that calls him stays here, as the short pause takes it', () => {
  for (const said of ['J next song', 'Jes, volume up', 'Jay, next song', 'Chester next song', 'Just pause the music', 'Jester next song', 'next song, Jester', 'Jess, turn the volume down please']) {
    const call = addressed(said);
    assert.ok(call.woken && wholeCommand(call.rest), `${said} is whole at the short pause (early-act.js)`);
    assert.equal(staysHere(said), 'a command he knows', said);
  }
  // A request for his model, opened the same ways, is still sent.
  assert.equal(staysHere('Jay, what is the weather like in Boston tomorrow'), '');
  assert.equal(staysHere('Chester, text Mom that I am running late'), '');
});

test("every yes or no the conversation takes at the short pause stays here; anything more is sent", () => {
  const source = fs.readFileSync(new URL('../desktop/src/main/conversation.js', import.meta.url), 'utf8');
  const shape = (name) => new RegExp(source.match(new RegExp(`^const ${name} = /(.*)/i;$`, 'm'))[1], 'i');
  const YES = shape('YES');
  const EARLY_NO = shape('EARLY_NO');
  const answers = [
    'yes', 'yes send it', 'yes, go ahead', 'okay sounds good', 'sure go for it', "yes that's fine", 'yes please do', 'no, not now please',
    'no thanks', 'nope', 'not now', 'of course', 'absolutely, go ahead', 'yeah do it', 'okay, allow it', 'alright, sounds good thanks',
    "that's right", 'yes yes okay sure', 'nah', 'no please', "no don't", 'Jester, yes send it', 'J, no thanks', 'definitely, go for it thank you'
  ];
  let taken = 0;
  for (const said of answers) {
    const call = addressed(said);
    const meant = call.woken ? call.rest : said;
    if (YES.test(meant) || EARLY_NO.test(meant)) taken += 1;
    assert.equal(staysHere(said), 'an answer', said);
  }
  assert.ok(taken >= 20, `most of these are taken at the pause (${taken})`);
  for (const said of ['okay, what time is it in Tokyo', 'yes and also add milk to my shopping list', 'no I meant the meeting on Friday afternoon']) assert.equal(staysHere(said), '', said);
});

test("let go of mid-request: stopped, not counted against the minute's share, and the words heard here at once", async () => {
  const asked = [];
  const fetch = (url, init) => {
    asked.push(init);
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  };
  const lines = [];
  const hearing = createCloudHearing({ fetch, perMinute: 1, log: (line) => lines.push(line) });
  hearing.configure(config);
  const stop = new AbortController();
  let told = false;
  const pending = hearing.words(new Float32Array(RATE), local(), { named: true, signal: stop.signal, onAsk: () => (told = true) });
  await flush();
  assert.ok(told, 'told when it was sent');
  stop.abort();
  const got = await pending;
  assert.equal(got.heardBy, 'here');
  assert.equal(got.why, 'let go');
  assert.equal(got.text, SAID);
  assert.ok(asked[0].signal.aborted, 'the request itself is stopped');
  assert.match(lines.at(-1), /let go after \d+ ms/);
  // The minute's one share wasn't used: the next goes.
  const quick = createCloudHearing({ fetch: fakeGroq().fetch, perMinute: 1 });
  quick.configure(config);
  const done = new AbortController();
  const next = hearing.words(new Float32Array(RATE), local(), { named: true, signal: done.signal });
  await flush();
  assert.equal(asked.length, 2, "sent: the one let go didn't count");
  done.abort();
  // Let go before it's sent: nothing goes.
  const before = new AbortController();
  before.abort();
  assert.equal((await quick.words(new Float32Array(RATE), local(), { named: true, signal: before.signal })).why, 'let go');
  await next;
});

/** A Groq that holds each request until it's answered by hand (or let go of). */
function heldGroq() {
  const asked = [];
  const fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const one = { init, answer: (text) => resolve({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ text }) }) };
      asked.push(one);
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  return { fetch, asked };
}

/** What the recognizer here hears, by how loud the made-up speech was (each utterance its own level). */
const byLevel = (texts) => async (stream) => {
  let most = 0;
  for (const value of stream.samples || []) most = Math.max(most, value);
  return { text: texts[Math.round(most * 100)] || '' };
};

test("in the speech service: Groq's wait doesn't hold the recognizer: nothing said meanwhile is lost, a quick command is still early, and all are told in order", async () => {
  const groq = heldGroq();
  const texts = { 70: 'Jester, what is on my calendar tomorrow', 71: 'Jester and what about Friday afternoon then', 72: 'Jester volume up' };
  const s = await service({ voice: [1, 0], groq, decode: byLevel(texts), hearing: { timeoutMs: 60_000 } });
  await s.post({ type: 'start', model: 'fake' });
  await s.post({ type: 'cloud', config });
  await s.post({ type: 'voiceprint', print: [1, 0] });
  await s.post({ type: 'listen' });
  // Three utterances, each ended before Groq has answered the first.
  await s.feed(2, 0.7);
  await s.feed(0.8, 0);
  await s.feed(2, 0.71);
  await s.feed(0.8, 0);
  await s.feed(1.2, 0.72);
  await s.feed(0.8, 0);
  assert.equal(groq.asked.length, 2, 'the two for his model sent, the volume not');
  assert.equal(s.messages.filter((m) => m.type === 'wake').length, 3, 'his name looked for in each while Groq was asked');
  const early = s.messages.filter((m) => m.type === 'early').map((m) => m.text);
  assert.deepEqual(early, ['Jester volume up'], 'the quick command taken at its pause, not waiting on Groq');
  assert.equal(s.messages.filter((m) => m.type === 'heard').length, 0, 'nothing told ahead of the first');
  groq.asked[1].answer('Jester, and what about Friday afternoon then?');
  for (let i = 0; i < 10; i += 1) await flush();
  assert.equal(s.messages.filter((m) => m.type === 'heard').length, 0, 'the second waits for the first');
  groq.asked[0].answer('Jester, what is on my calendar tomorrow?');
  for (let i = 0; i < 10; i += 1) await flush();
  assert.deepEqual(s.messages.filter((m) => m.type === 'heard').map((m) => m.text), ['Jester, what is on my calendar tomorrow?', 'Jester, and what about Friday afternoon then?', 'Jester volume up']);
});

test('in the speech service: a request said with pauses in it goes to Groq twice at most, the one let go not counted', async () => {
  const groq = heldGroq();
  const lines = [];
  const s = await service({ voice: [1, 0], groq, decode: async () => ({ text: "Jester, text Mom tell her I'm late and I'll grab milk on the way" }), hearing: { timeoutMs: 60_000, log: (line) => lines.push(line) } });
  await s.post({ type: 'start', model: 'fake' });
  await s.post({ type: 'cloud', config });
  await s.post({ type: 'voiceprint', print: [1, 0] });
  await s.post({ type: 'listen' });
  for (let i = 0; i < 3; i += 1) {
    await s.feed(1);
    await s.feed(0.4, 0);
  }
  await s.feed(1);
  await s.feed(0.8, 0);
  assert.ok(s.messages.filter((m) => m.type === 'resumed').length >= 3, 'read at each pause, and gone on from');
  assert.equal(groq.asked.length, 2, 'sent at the first pause and once it was over, not at every pause');
  assert.ok(groq.asked[0].init.signal.aborted, 'the first, let go of, was stopped');
  assert.ok(lines.some((line) => /let go after/.test(line)));
  groq.asked[1].answer("Jester, text Mom: tell her I'm late, and I'll grab milk on the way.");
  for (let i = 0; i < 10; i += 1) await flush();
  assert.deepEqual(s.messages.filter((m) => m.type === 'heard').map((m) => m.text), ["Jester, text Mom: tell her I'm late, and I'll grab milk on the way."]);
});

test('in the speech service: "J, next song" and a yes to his question are never sent', async () => {
  for (const text of ['J, next song', 'Jes, volume up', 'Jester, yes send it', 'okay sounds good']) {
    const groq = fakeGroq();
    const s = await service({ voice: [1, 0], groq, decode: async () => ({ text }) });
    await said(s);
    assert.equal(s.messages.find((m) => m.type === 'early')?.text, text, `${text}: told at the pause`);
    assert.equal(groq.asked.length, 0, `${text}: nothing sent`);
  }
});

test('his name, heard here and missing from Groq’s words, is put back on them', () => {
  const back = [
    ['Just open the connections and play it.', 'Jester, open the conections and play it', 'Jester, open the connections and play it.'],
    ['Open the New York Times Connections and solve them.', 'jester open the new york time connections and solve them', 'Jester, Open the New York Times Connections and solve them.'],
    ['Chess, what time is it in Tokyo?', 'Jester, what time is it in tokio', 'Jester, what time is it in Tokyo?'],
    ['Hey, Jess, I need you to find a restaurant in Ybor City.', 'Hey Jester I need you to find a restaurant in Eber City', 'Jester, I need you to find a restaurant in Ybor City.'],
    ['Guess, open the connections for me', 'Jester, hope in the connections for me', 'Jester, open the connections for me']
  ];
  for (const [cloud, here, both] of back) assert.equal(withHisName(cloud, here), both, cloud);
  // Not first here, or nothing the two agree on near the start: the words heard here are kept, as before.
  for (const [cloud, here] of [
    ['What time is it in Tokyo?', 'what time is it in tokyo, Jester?'],
    ['The bread is in. Set a timer for forty minutes.', 'The bread’s in. Jester, set a timer for forty minutes'],
    ['Something else altogether was written.', 'Jester, open my notes and read them']
  ]) assert.equal(withHisName(cloud, here), '', cloud);
});

test('so Groq’s better reading is the one used, with his name from here', async () => {
  const groq = fakeGroq({ text: 'Guess, open the New York Times Connections and solve them.' });
  const logged = [];
  const hearing = createCloudHearing({ fetch: groq.fetch, log: (...parts) => logged.push(parts.join(' ')) });
  hearing.configure(config);
  const got = await hearing.words(new Float32Array(RATE), local('Jester, open the new york time collections and solve them'), { named: true });
  assert.equal(got.heardBy, 'groq');
  assert.equal(got.text, 'Jester, open the New York Times Connections and solve them.');
  assert.match(logged.at(-1), /his name kept from here/);
});
