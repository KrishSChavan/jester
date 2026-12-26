import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createConversationLog } from '../desktop/src/main/conversation-log.js';
import { createModelFetcher, FIRST_SET, MODEL_FILES } from '../desktop/src/main/speech/model-fetch.js';
import { TURN_MODEL } from '../desktop/src/main/speech/models.js';
import { createRoom } from '../desktop/src/main/speech/room.js';
import { createTurnSense, FINISHED, LATE_MS, turnThreads } from '../desktop/src/main/turn.js';
import { FRAMES, MELS, TURN_SAMPLES, turnFeatures } from '../desktop/src/main/turn/features.js';
import { judged, scored, worthLearning } from '../desktop/src/main/voiceprint.js';
import { named, wakesEarly } from '../desktop/src/main/wake.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ——— The port of Pipecat's features, held to what its Python wrote (fixtures/smart-turn/reference.py) ———

const FIXTURES = new URL('./fixtures/smart-turn/', import.meta.url);
const clip = (name) => {
  const bytes = fs.readFileSync(new URL(`${name}.s16`, FIXTURES));
  return Float32Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2) / 32768);
};
/** The two made from whole numbers, as reference.py makes them. */
function noise() {
  let x = 12345n;
  return Float32Array.from({ length: 48000 }, () => {
    x = (x * 1103515245n + 12345n) % 2147483648n;
    return (Number((x >> 16n) % 6001n) - 3000) / 32768;
  });
}
function falling() {
  let phase = 0;
  return Float32Array.from({ length: 160000 }, (_, i) => {
    phase = (((phase + 9000 - Math.floor(i / 20)) % 65536) + 65536) % 65536;
    return (Math.floor(Math.abs(phase - 32768) / 2) - 8192) / 32768;
  });
}
const TURNS = { noise, falling, whole: () => clip('whole'), part: () => clip('part') };
const SAID = JSON.parse(fs.readFileSync(new URL('said.json', FIXTURES), 'utf8'));

for (const [name, samples] of Object.entries(TURNS)) {
  test(`what Smart Turn reads of a turn is what Pipecat’s own code makes of it: ${name}`, () => {
    const made = turnFeatures(samples());
    assert.equal(made.length, MELS * FRAMES);
    const theirs = fs.readFileSync(new URL(`${name}.f32`, FIXTURES));
    let worst = 0;
    for (let mel = 0; mel < MELS; mel += 1) for (let t = 0; t < FRAMES / 5; t += 1) worst = Math.max(worst, Math.abs(made[mel * FRAMES + t * 5] - theirs.readFloatLE((mel * (FRAMES / 5) + t) * 4)));
    assert.ok(worst <= 1e-5, `off by ${worst}`);
  });
}

test('silence reads as the floor of it, and only the last eight seconds count', () => {
  assert.ok(turnFeatures(new Float32Array(TURN_SAMPLES)).every((value) => value === -1.5));
  const long = falling();
  assert.deepEqual(turnFeatures(long), turnFeatures(long.subarray(long.length - TURN_SAMPLES)));
});

test('and the model says of them what it says in Python', { skip: !fs.existsSync(TURN_MODEL) && 'Smart Turn isn’t downloaded' }, async () => {
  const ort = await import('../desktop/node_modules/onnxruntime-web/dist/ort.node.min.mjs');
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(fs.readFileSync(TURN_MODEL));
  for (const [name, samples] of Object.entries(TURNS)) {
    const { logits } = await session.run({ input_features: new ort.Tensor('float32', turnFeatures(samples()), [1, MELS, FRAMES]) });
    // Its sums are in eighths of a byte, and WebAssembly's round a hair differently.
    assert.ok(Math.abs(logits.data[0] - SAID[name]) < 0.02, `${name}: ${logits.data[0]} against ${SAID[name]}`);
  }
  assert.ok(SAID.whole > FINISHED && SAID.part < FINISHED, 'a sentence said whole is finished; stopped at “on”, it isn’t');
});

// ——— turn.js: never something he depends on ———

function sense(options = {}) {
  const children = [];
  const logged = [];
  const made = createTurnSense({
    fork: () => {
      const child = Object.assign(new EventEmitter(), { sent: [], postMessage(message) { this.sent.push(message); }, kill() { this.killed = true; } });
      children.push(child);
      return child;
    },
    model: () => '/models/turn.onnx', threads: 2, giveUpMs: 30, log: (...parts) => logged.push(parts.join(' ')), ...options
  });
  return { made, children, logged };
}

test('it’s loaded only while he listens, with the model here and the setting on; until then, and after, it says nothing', async () => {
  const { made, children } = sense();
  assert.equal(await made.ask(new Float32Array(1)), null);
  assert.equal(children.length, 0);
  made.want(true);
  assert.deepEqual(children[0].sent, [{ type: 'start', model: '/models/turn.onnx', threads: 2 }]);
  assert.equal(await made.ask(new Float32Array(1)), null, 'still loading');
  children[0].emit('message', { type: 'ready', loadMs: 9 });
  const answer = made.ask(new Float32Array(1));
  children[0].emit('message', { type: 'said', id: children[0].sent.at(-1).id, score: 0.9, ms: 40 });
  assert.deepEqual(await answer, { score: 0.9, ms: 40 });
  made.want(false);
  assert.equal(children[0].killed, true);
  let on = true;
  let file = '';
  const other = sense({ model: () => file, on: () => on });
  other.made.want(true);
  assert.equal(other.children.length, 0, 'not downloaded');
  file = '/m';
  other.made.sync();
  assert.equal(other.children.length, 1, 'arrived');
  on = false;
  other.made.sync();
  assert.equal(other.children[0].killed, true);
});

test('gone, silent, broken or too slow, it says nothing, and stops being asked', async () => {
  const gone = sense();
  gone.made.want(true);
  gone.children[0].emit('message', { type: 'ready' });
  const lost = gone.made.ask(new Float32Array(1));
  gone.children[0].emit('exit', 1);
  assert.equal(await lost, null);
  for (let i = 1; i < 6; i += 1) gone.children[i]?.emit('exit', 1);
  assert.equal(gone.children.length, 3, 'started again, but not for ever');

  const silent = sense();
  silent.made.want(true);
  silent.children[0].emit('message', { type: 'ready' });
  assert.equal(await silent.made.ask(new Float32Array(1)), null);

  const broken = sense();
  broken.made.want(true);
  broken.children[0].emit('message', { type: 'error', detail: 'not a model' });
  broken.made.sync();
  assert.equal(broken.children.length, 1);

  const slow = sense();
  slow.made.want(true);
  slow.children[0].emit('message', { type: 'ready' });
  for (let i = 0; i < 3; i += 1) {
    const answer = slow.made.ask(new Float32Array(1));
    slow.children[0].emit('message', { type: 'said', id: slow.children[0].sent.at(-1).id, score: 0.9, ms: LATE_MS + 50 });
    await answer;
  }
  assert.equal(slow.children[0].killed, true);
  slow.made.sync();
  assert.equal(slow.children.length, 1);
  assert.match(slow.logged.at(-1), /too long to be any use/);
  assert.deepEqual([turnThreads(1), turnThreads(4), turnThreads(14)], [1, 2, 4]);
});

// ——— speech/service.js: when an utterance is over ———

const RATE = 16000;
const WINDOW = 512;
/** The real service, on made-up audio and detectors, as tests/desktop-speech.test.mjs runs it. */
function service({ text = 'Jester, I was thinking about', voice = null } = {}) {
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
        return;
      }
      this.voiced = 0;
      this.quiet += samples.length;
      if (this.detected && this.quiet / RATE >= this.config.minSilenceDuration) { this.segments += 1; this.detected = false; }
    }
    isDetected() { return this.detected; }
    isEmpty() { return !this.segments; }
    pop() { this.segments -= 1; }
    flush() {}
  }
  class OfflineRecognizer {
    createStream() { return { acceptWaveform() {} }; }
    async decodeAsync() { return { text: typeof text === 'function' ? text() : text }; }
  }
  class SpeakerEmbeddingExtractor {
    createStream() { return { acceptWaveform() {}, inputFinished() {} }; }
    isReady() { return true; }
    compute() { return Float32Array.from(voice); }
  }
  const source = fs.readFileSync(new URL('../desktop/src/main/speech/service.js', import.meta.url), 'utf8').replace(/^import .*;$/gm, '').replace('import.meta.url', "'file:///speech/service.js'");
  vm.runInNewContext(source, {
    fs: { existsSync: () => voice !== null }, path: {}, createRequire: () => () => ({ Vad, OfflineRecognizer, SpeakerEmbeddingExtractor }),
    judged, scored, worthLearning, named, wakesEarly, createRoom, modelDir: () => '', SPEECH_MODELS: { fake: { kind: 'offline', config: () => ({}) } }, VAD_MODEL: '', VOICE_MODEL: '',
    process: { env: {}, parentPort: { postMessage: (message) => messages.push(message), on: (_name, fn) => { receive = fn; } } },
    performance: { now: () => time }, Date: { now: () => time }, Float32Array, console
  });
  const post = (data) => receive({ data });
  const all = (type) => messages.filter((message) => message.type === type);
  return {
    messages, post, all,
    async feed(seconds, level = 0.7) {
      for (let frames = Math.round((seconds * RATE) / WINDOW); frames > 0; frames -= 1) {
        time += (WINDOW / RATE) * 1000;
        await post({ type: 'audio', samples: new Float32Array(WINDOW).fill(level) });
      }
      await flush();
    },
    async begin(turns = true) {
      await post({ type: 'start', model: 'fake' });
      if (turns) await post({ type: 'turns', on: true });
      await post({ type: 'listen' });
    }
  };
}

test('at a short pause the whole turn so far goes to be judged, its last eight seconds at most; said to be over, it is', async () => {
  const s = service();
  await s.begin();
  await s.feed(12);
  await s.feed(0.35, 0);
  const [turn] = s.all('turn');
  assert.equal(turn.samples.length, TURN_SAMPLES);
  assert.equal(s.all('early')[0].pause, turn.pause);
  assert.equal(s.all('heard').length, 0);
  await s.post({ type: 'over', pause: turn.pause });
  await flush();
  const [heard] = s.all('heard');
  assert.equal(heard.early, true, 'what was read at the pause is what was said');
  assert.ok(heard.afterMs >= 300 && heard.afterMs < 450, `${heard.afterMs} ms after the last word`);
  assert.ok(Math.abs(heard.endedAt - heard.startedAt - 12000) < 150, 'and its last word was when it was');
  await s.feed(2, 0);
  assert.equal(s.all('heard').length, 1, 'once');
  assert.equal(s.all('speech').length, 1, 'the rest of the pause starts nothing');
});

test('not finished, it’s listened on for past 0.6 s, but no longer than a second and a half', async () => {
  const s = service();
  await s.begin();
  await s.feed(2);
  await s.feed(0.35, 0);
  await s.post({ type: 'hold', pause: s.all('turn')[0].pause });
  await s.feed(0.95, 0);
  assert.equal(s.all('heard').length, 0, '1.3 s');
  await s.feed(0.35, 0);
  const [heard] = s.all('heard');
  assert.ok(heard, '1.65 s');
  assert.ok(heard.afterMs >= 1500 && heard.afterMs < 1650, `${heard.afterMs}`);
  assert.ok(Math.abs(heard.endedAt - heard.startedAt - 2000) < 150);
});

test('a word begun just as the long pause runs out isn’t cut off from the rest', async () => {
  const s = service();
  await s.begin();
  await s.feed(2);
  await s.feed(0.35, 0);
  await s.post({ type: 'hold', pause: s.all('turn')[0].pause });
  await s.feed(1.1, 0);
  await s.feed(1);
  assert.equal(s.all('heard').length, 0);
  await s.feed(0.35, 0);
  assert.equal(s.all('turn').length, 2, 'the same turn, judged again');
  await s.post({ type: 'over', pause: s.all('turn')[1].pause });
  await flush();
  assert.ok(s.all('heard')[0].seconds > 3);
});

test('held as unfinished, and then it’s a command or there was nothing in it: over when it always was, or at once if that’s gone by', async () => {
  for (const after of [0, 0.5]) {
    const s = service();
    await s.begin();
    await s.feed(2);
    await s.feed(0.35, 0);
    const { pause } = s.all('turn')[0];
    await s.post({ type: 'hold', pause });
    await s.feed(after, 0);
    assert.equal(s.all('heard').length, 0);
    // Another pause's word is nothing to this one.
    await s.post({ type: 'release', pause: pause + 1 });
    await flush();
    assert.equal(s.all('heard').length, 0);
    await s.post({ type: 'release', pause });
    await flush();
    assert.equal(s.all('heard').length, after ? 1 : 0);
    await s.feed(0.3, 0);
    assert.equal(s.all('heard').length, 1);
    assert.ok(s.all('heard')[0].afterMs < (after ? 900 : 640), `${s.all('heard')[0].afterMs}`);
  }
  const empty = service({ text: () => '' });
  await empty.begin();
  await empty.feed(2);
  await empty.feed(0.35, 0);
  await empty.post({ type: 'hold', pause: empty.all('turn')[0].pause });
  await empty.feed(0.3, 0);
  assert.equal(empty.all('early').length, 0);
});

test('where the pause was, in all the audio it’s been given: whatever the size it comes in', async () => {
  const s = service();
  await s.begin();
  await s.feed(2);
  await s.feed(0.35, 0);
  const [turn] = s.all('turn');
  const all = Math.round((2 * RATE) / WINDOW) + Math.round((0.35 * RATE) / WINDOW);
  assert.ok(turn.upTo <= all * WINDOW && turn.upTo > all * WINDOW - 0.1 * RATE);
  assert.equal(turn.upTo % WINDOW, 0);
  // The same, brought in one lot: what's after the pause in it isn't counted in.
  const lump = service();
  await lump.begin();
  await lump.feed(2);
  await lump.post({ type: 'audio', samples: new Float32Array(Math.round((0.35 * RATE) / WINDOW) * WINDOW + 1124) });
  await flush();
  assert.equal(lump.all('turn')[0].upTo, turn.upTo);
});

test('talking again after it, they’re still in the same turn, which is judged again whole', async () => {
  const s = service();
  await s.begin();
  await s.feed(2);
  await s.feed(0.35, 0);
  await s.post({ type: 'hold', pause: s.all('turn')[0].pause });
  await s.feed(0.8, 0);
  await s.feed(1.5);
  await s.feed(0.35, 0);
  assert.equal(s.all('resumed').length, 1);
  assert.equal(s.all('speech').length, 1);
  const [first, second] = s.all('turn');
  assert.equal(second.startedAt, first.startedAt);
  assert.ok(second.samples.length > first.samples.length + RATE * 2, 'all of it');
  // The first pause's answer comes late, for the one that's over: it says nothing of this one.
  await s.post({ type: 'over', pause: first.pause });
  await s.feed(0.1, 0);
  assert.equal(s.all('heard').length, 0);
  await s.post({ type: 'over', pause: second.pause });
  await flush();
  assert.equal(s.all('heard').length, 1);
  assert.ok(s.all('heard')[0].seconds > 4.5);
});

test('with no word of it, or with it switched off, a turn ends at 0.6 s as it always did', async () => {
  for (const on of [true, false]) {
    const s = service();
    await s.begin(on);
    await s.feed(2);
    await s.feed(0.5, 0);
    assert.equal(s.all('heard').length, 0);
    assert.equal(s.all('turn').length, on ? 1 : 0);
    assert.equal('pause' in s.all('early')[0], on);
    await s.feed(0.2, 0);
    assert.equal(s.all('heard').length, 1);
    assert.ok(s.all('heard')[0].afterMs >= 600 && s.all('heard')[0].afterMs < 640);
  }
});

test('a stranger’s voice goes no further: not judged by how it sounds either', async () => {
  const s = service({ voice: [0, 1, 0] });
  await s.begin();
  await s.post({ type: 'voiceprint', print: [1, 0, 0] });
  await s.feed(2);
  await s.feed(0.7, 0);
  assert.equal(s.all('stranger').length, 1);
  assert.equal(s.all('turn').length, 0);
});

// ——— speech.js: who says ———

test('speech.js: finished talk ends it, unfinished holds it, and a command or a late word leaves it alone', async () => {
  const electron = `data:text/javascript,
    export const app = { on: () => undefined };
    export const ipcMain = { handle: () => undefined, on: () => undefined };
    export const utilityProcess = { fork: (...args) => globalThis.__turnFork(...args) };`;
  const models = 'data:text/javascript,export const isInstalled = () => true; export const pickModel = () => "fake"; export const SPEECH_CHOICES = [];';
  registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : specifier === './speech/models.js' && context.parentURL?.endsWith('speech.js?turns') ? { url: models, shortCircuit: true } : next(specifier, context)) });
  const child = Object.assign(new EventEmitter(), { sent: [], stderr: new EventEmitter(), postMessage(message) { this.sent.push(message); }, kill() {} });
  globalThis.__turnFork = () => child;
  const { startSpeech } = await import('../desktop/src/main/speech.js?turns');
  const speech = startSpeech();
  let score = 0.9;
  let talk = true;
  let where;
  const wanted = [];
  speech.useTurns({ want: (on) => wanted.push(on), ask: async (_samples, at) => ((where = at), score === null ? null : { score, ms: 40 }) }, async () => talk);
  const heard = [];
  speech.listen((text, message) => heard.push(message));
  assert.ok(child.sent.some((message) => message.type === 'turns' && message.on === true));
  assert.equal(wanted.at(-1), true);
  let pause = 0;
  const said = async () => {
    pause += 1;
    const from = child.sent.length;
    child.emit('message', { type: 'turn', pause, startedAt: 5, samples: new Float32Array(1) });
    child.emit('message', { type: 'early', pause, startedAt: 5, text: 'I was thinking' });
    await wait(5);
    return child.sent.slice(from).map((message) => `${message.type} ${message.pause}`);
  };
  score = 0.2;
  assert.deepEqual(await said(), ['hold 1']);
  score = 0.5;
  assert.deepEqual(await said(), ['hold 2'], 'exactly half is unfinished, as Pipecat has it');
  talk = false;
  score = 0.9;
  assert.deepEqual(await said(), []);
  talk = true;
  assert.deepEqual(await said(), ['over 4']);
  child.emit('message', { type: 'heard', text: 'I was thinking', startedAt: 5, score: null });
  assert.deepEqual(heard[0].sounded, { score: 0.9, ms: 40, held: 2, over: true });
  // His server's a second or two reading what was said: unfinished, it's held from when it's told, and let go again
  // when what was read is a command.
  score = 0.2;
  for (const [ordinary, then] of [[true, []], [false, ['release']]]) {
    pause += 1;
    talk = ordinary;
    const from = child.sent.length;
    child.emit('message', { type: 'turn', pause, startedAt: 6, samples: new Float32Array(1) });
    await wait(5);
    assert.deepEqual(child.sent.slice(from).map((message) => message.type), ['hold']);
    child.emit('message', { type: 'early', pause, startedAt: 6, text: 'Jester, open' });
    await wait(5);
    assert.deepEqual(child.sent.slice(from + 1).map((message) => message.type), then);
  }
  child.emit('message', { type: 'heard', text: 'Jester, open', startedAt: 6, score: null });
  assert.deepEqual(heard[1].sounded, { score: 0.2, ms: 40, held: 1 }, 'one pause waited on past, not the one let go');
  // How much has come since the pause goes with the asking.
  speech.feed(new Float32Array(700));
  speech.feed(new Float32Array(300));
  child.emit('message', { type: 'turn', pause: 99, startedAt: 7, samples: new Float32Array(1), upTo: 600 });
  assert.deepEqual(where, { behind: 400 });
  talk = true;
  score = null;
  assert.deepEqual(await said(), []);
  speech.stopListening();
  assert.equal(wanted.at(-1), false);
  // Let go at once, rather than in ten minutes.
  speech.setEnabled(false);
  delete globalThis.__turnFork;
});

// ——— conversation.js: what's talk ———

function jester(more = {}) {
  let time = 1_000_000;
  const logged = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-ordinary-'));
  const assistant = { asking: false, running: false, answer() {}, cancel() {}, async confirm() { return true; } };
  const conversation = createConversation({
    chat: async () => ({ say: more.reply || 'I see what you mean.', do: '' }),
    speaker: { say: async (_text, { onSound } = {}) => onSound?.(), stop() {} },
    memory: createConversationLog({ file: path.join(dir, 'conversation.json'), now: () => time }),
    recollections: { keep: async () => '', relevant: () => [], forget: () => undefined },
    knowsYou: () => true,
    commands: { knows: async (text) => /^(?:open|volume|pause)/i.test(text), risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done' } }) },
    assistant, show: () => undefined, log: (...parts) => logged.push(parts.join(' ')), now: () => time, ...more
  });
  return { conversation, assistant, logged, at: () => time, pass: (ms) => (time += ms), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('talk to him goes by how it sounds; a command, a yes or no, his name alone and what isn’t to him go as they did', async () => {
  const j = jester();
  const ordinary = (text) => j.conversation.ordinary(text, { startedAt: j.at() });
  assert.equal(await ordinary('Jester, I was thinking about the trip'), true);
  for (const text of ['Jester, open Spotify', 'Jester, volume 30', 'Jester, pause the music', 'Jester.', 'I was thinking about the trip', '']) assert.equal(await ordinary(text), false, text);
  // Just after he's spoken, it needs no name.
  await j.conversation.heard('Jester, how are you?', { startedAt: j.at() });
  j.pass(2000);
  assert.equal(await ordinary('well it all started when I'), true);
  for (const text of ['yes', 'No.', 'stop', 'hold on', 'open Notes']) assert.equal(await ordinary(text), false, text);
  // While he waits on leave, whatever's said ends when it always did.
  j.assistant.asking = true;
  assert.equal(await ordinary('Jester, I was thinking about the trip'), false);
  j.done();
});

test('the log says how it sounded, and how long that took to tell', async () => {
  const j = jester();
  await j.conversation.heard('Jester, how are you?', { startedAt: j.at(), lag: 380, sounded: { score: 0.93, ms: 52, held: 1 } });
  assert.match(j.logged.find((line) => line.startsWith('turn:')), /heard 380 ms after the last word · sounded finished \(0\.93, read in 52 ms\), waited on past 1 pause · /);
  j.pass(2000);
  await j.conversation.heard('Jester, and you?', { startedAt: j.at(), lag: 640 });
  assert.doesNotMatch(j.logged.findLast((line) => line.startsWith('turn:')), /sounded/);
  j.done();
});

test('a turn that ended early: words begun right after it go on from it with no name, and later ones don’t', async () => {
  for (const [over, after, taken] of [[true, 150, true], [false, 150, false], [true, 700, false]]) {
    const asked = [];
    const j = jester({ chat: (request) => (asked.push(request.text), new Promise(() => undefined)) });
    const startedAt = j.at();
    j.conversation.heard('Jester, I was thinking about the trip', { startedAt, lag: 380, sounded: { score: 0.9, ms: 50, held: 0, over } });
    await wait(5);
    j.pass(after);
    j.conversation.heard('the one to Lisbon in the spring', { startedAt: j.at() });
    await wait(5);
    assert.equal(asked.some((text) => /Lisbon/.test(text)), taken, `${over} ${after}`);
    j.done();
  }
});

test('told to go, or tapped off, a turn that ended early leaves nothing open behind it', async () => {
  for (const how of ['Bye Jester.', 'Jester, go away.', 'tapped']) {
    const asked = [];
    const j = jester({ chat: async (request) => (asked.push(request.text), { say: 'I see what you mean.', do: '' }) });
    await j.conversation.heard('Jester, how are you?', { startedAt: j.at() });
    j.pass(3000);
    const startedAt = j.at();
    j.pass(900);
    if (how === 'tapped') j.conversation.stopListening({ saying: true, startedAt });
    const words = how === 'tapped' ? 'and what about the trip' : how;
    j.conversation.heard(words, { startedAt, lag: 380, sounded: { score: 0.9, ms: 50, held: 0, over: true } });
    j.pass(150);
    await j.conversation.heard('did you feed the cat', { startedAt: j.at() });
    assert.equal(asked.some((text) => /cat/.test(text)), false, how);
    j.done();
  }
});

// ——— The download ———

test('the model’s fetched from one commit of Smart Turn’s own, after the first set, and kept only if it’s the file it should be', async () => {
  assert.match(MODEL_FILES.turn.release, /^https:\/\/huggingface\.co\/pipecat-ai\/smart-turn-v3\/resolve\/[0-9a-f]{40}\/$/);
  assert.equal(MODEL_FILES.turn.sha256.length, 64);
  assert.equal(path.basename(TURN_MODEL), MODEL_FILES.turn.file);
  assert.ok(!FIRST_SET.includes('turn'));
  const good = Buffer.from('a model');
  const models = { turn: { file: 't.onnx', release: 'https://models.test/', size: good.length, sha256: createHash('sha256').update(good).digest('hex') } };
  for (const [body, kept] of [[good, true], [Buffer.from('a m0del'), false]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-fetch-'));
    const fetcher = createModelFetcher({ dir, models, retryMs: [], fetchImpl: async () => new Response(body, { headers: { 'content-length': String(body.length) } }) });
    await fetcher.want(['turn']).done;
    assert.equal(fetcher.has('turn'), kept);
    assert.equal(fetcher.state().error, kept ? '' : 'What came isn’t the file it should be.');
    assert.deepEqual(fs.readdirSync(dir), kept ? ['t.onnx'] : [], 'nothing of it left to carry on from');
    fs.rmSync(dir, { recursive: true });
  }
});
