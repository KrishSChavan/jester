import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createSpeaker } from '../desktop/src/main/speaker.js';
import { createRemoteTurns, createRemoteVoice, createRemoteVoicePage, createWebGateway } from '../desktop/src/main/web-gateway.js';

const KEY = 'cloud-voice-test-key-0123';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(5);
  }
};
const wav = (who, text) => new Uint8Array(Buffer.from(`${who}:${text}`));
const said = (bytes) => Buffer.from(bytes).toString();

/**
 * His brain on a server (gateway, voice page, speaker) and a Mac (cloud link) being talked to, over a real socket.
 * `mac`: how the Mac makes his voice (null: it has none); `server`: the server's own voice.
 */
async function rig(t, { mac = null, state = 'ready', voiceState = () => state, voiceLoaded = () => true, serverVoice = 'george', playMs = 5, hearTurn = null } = {}) {
  let page;
  const gateway = createWebGateway({ key: KEY, port: 0, onMessage: async () => null, onStorage: async () => null, onVoiceStatus: (report) => page.status(report) });
  page = createRemoteVoicePage(gateway);
  const port = await gateway.ready;
  const madeHere = [];
  const local = {
    warmed: 0,
    warm() {
      this.warmed += 1;
    },
    async sound(text) {
      madeHere.push(text);
      await wait(20);
      return { bytes: wav('server', text), type: 'audio/wav', seconds: text.length * 0.06, tookMs: 20 + text.length * 30 };
    }
  };
  const voice = createRemoteVoice(gateway, local, { voice: () => serverVoice });
  const lines = [];
  const speaker = createSpeaker({ voice, play: (bytes, type, options) => page.play(bytes, type, options), stopPlaying: () => page.stop(), system: { say: async () => undefined, stop: () => undefined }, log: (...words) => lines.push(words.join(' ')) });

  const played = [];
  const asked = [];
  const warmed = [];
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${KEY}`),
    onVoice: () => undefined,
    onPlay: (sound) => {
      if (sound.stop) return;
      played.push(said(sound.bytes));
      setTimeout(() => link.status({ ended: sound.id }), playMs);
    },
    handsState: () => ({ running: false, asking: false, abilities: {} }),
    idleSeconds: () => 0,
    onHands: async () => null,
    hearTurn,
    ...(mac
      ? {
          makeVoice: async (text, options) => {
            asked.push({ text, ...options, signal: undefined });
            return mac(text, options);
          },
          voiceState,
          voiceLoaded,
          onWarm: (named) => warmed.push(named)
        }
      : {})
  });
  t.after(() => {
    link.close();
    gateway.close();
  });
  await until(() => gateway.voiceClient?.role === 'mac');
  return { gateway, page, speaker, voice, local, link, played, asked, madeHere, warmed, lines };
}

const macVoice = async (text, { signal } = {}) => {
  await wait(5);
  if (signal?.aborted) return null;
  return { bytes: wav('mac', text), type: 'audio/wav', seconds: text.length * 0.06, tookMs: 5 };
};

test('the Mac being talked to makes his voice itself: the server makes none, and no sound is sent down', async (t) => {
  const { gateway, speaker, voice, played, asked, madeHere } = await rig(t, { mac: macVoice });
  assert.match(voice.where, /^there:mac:/);
  const frames = [];
  const original = gateway.play;
  gateway.play = (...args) => (frames.push(args), original(...args));
  await speaker.say('Good evening. Your wrap-up is ready. Want me to read it?');
  assert.deepEqual(played, ['mac:Good evening.', 'mac:Your wrap-up is ready.', 'mac:Want me to read it?']);
  assert.deepEqual(madeHere, []);
  // Asked for in the server's voice, not the Mac's own setting.
  assert.ok(asked.every((each) => each.voice === 'george'));
  // Only which piece to play goes down, never its sound.
  assert.ok(frames.every(([, bytes, , , made]) => bytes === null && Number.isFinite(made)));
});

test('a Mac without his voice downloaded is sent the server’s, as before', async (t) => {
  const { speaker, voice, played, asked, madeHere } = await rig(t, { mac: macVoice, state: 'missing' });
  assert.equal(voice.where, 'here');
  await speaker.say('Good evening. Your wrap-up is ready.');
  assert.deepEqual(played, ['server:Good evening.', 'server:Your wrap-up is ready.']);
  assert.deepEqual(asked, []);
  assert.deepEqual(madeHere, ['Good evening.', 'Your wrap-up is ready.']);
});

test('an older Mac that never said it makes his voice is sent the server’s', async (t) => {
  const { speaker, played } = await rig(t, { mac: null });
  await speaker.say('Hello there.');
  assert.deepEqual(played, ['server:Hello there.']);
});

test('a piece the Mac can’t make is made by the server, and the rest still by the Mac', async (t) => {
  let fails = 1;
  const { speaker, played } = await rig(t, { mac: async (text, options) => (fails-- > 0 ? null : macVoice(text, options)) });
  await speaker.say('Good evening. Your wrap-up is ready.');
  assert.deepEqual(played, ['server:Good evening.', 'mac:Your wrap-up is ready.']);
});

test('a Mac that says its voice is gone mid-line is not asked again', async (t) => {
  let state = 'ready';
  const rigged = await rig(t, {
    mac: async () => {
      state = 'missing';
      return null;
    },
    voiceState: () => state
  });
  await rigged.speaker.say('Good evening. Your wrap-up is ready.');
  assert.deepEqual(rigged.played, ['server:Good evening.', 'server:Your wrap-up is ready.']);
  assert.equal(rigged.asked.length, 1);
  assert.equal(rigged.voice.where, 'here');
});

test('a Mac too slow to answer is given up on, and the server says it', async (t) => {
  const { gateway, played } = await rig(t, { mac: () => new Promise(() => undefined) });
  const made = await gateway.make('Hello there.', { limitMs: 50 });
  assert.equal(made, null);
  assert.deepEqual(played, []);
});

test('a line cut short drops what the Mac made for it and hadn’t played', async (t) => {
  const { speaker, link, played, asked } = await rig(t, { mac: macVoice, playMs: 300 });
  const saying = speaker.say('Good evening. Your wrap-up is ready. Want me to read it?');
  // The first plays, the second's queued behind it, and the third is made and kept while they're said.
  await until(() => played.length === 2 && asked.length === 3);
  await wait(40);
  assert.equal(link.voiceKept, 1);
  speaker.stop();
  await saying;
  await wait(50);
  assert.deepEqual(played, ['mac:Good evening.', 'mac:Your wrap-up is ready.']);
  assert.equal(link.voiceKept, 0);
});

test('someone starting to talk to him loads the Mac’s voice, in the server’s choice of it', async (t) => {
  const { voice, local, warmed } = await rig(t, { mac: macVoice, serverVoice: 'emma' });
  voice.warm();
  await until(() => warmed.length === 1);
  assert.deepEqual(warmed, ['emma']);
  assert.equal(local.warmed, 1);
});

test('how quickly the Mac makes his voice is kept apart from how quickly the server does', async (t) => {
  // The server's voice is slow: its opening sentence is cut sooner. The Mac's isn't: it's cut where it always was.
  const slow = await rig(t, { mac: macVoice, state: 'missing' });
  const line = 'Your wrap-up is ready, the weather is cold and wet, and the gym is at eleven tomorrow.';
  for (let n = 0; n < 3; n++) await slow.speaker.say(line);
  const fast = await rig(t, { mac: macVoice });
  for (let n = 0; n < 3; n++) await fast.speaker.say(line);
  // And, slow, what comes after is cut at its breaths, so each part is made while the one before is said.
  assert.deepEqual(slow.played.slice(-3), ['server:Your wrap-up is ready,', 'server:the weather is cold and wet,', 'server:and the gym is at eleven tomorrow.']);
  assert.equal(fast.played.at(-2), 'mac:Your wrap-up is ready, the weather is cold');
});

test('a Mac whose voice was let go loads it again, and the server says the first piece meanwhile', async (t) => {
  let loaded = false;
  const rigged = await rig(t, { mac: macVoice, serverVoice: 'emma', voiceLoaded: () => loaded });
  const warm = rigged.warmed;
  const original = warm.push.bind(warm);
  warm.push = (named) => ((loaded = true), original(named));
  await rigged.speaker.say('Good evening. Your wrap-up is ready. Want me to read it?');
  assert.deepEqual(rigged.played, ['server:Good evening.', 'mac:Your wrap-up is ready.', 'mac:Want me to read it?']);
  assert.deepEqual([...rigged.warmed], ['emma']);
});

// 2026-12-08: his iPhone app makes his voice itself (native/jester-phone VoiceMaker.swift, web/shim.js makeHere), as a
// Mac does: the server, about half as fast as he talks, left pauses after commas and full stops.
test('his iPhone app makes his voice itself once it says so, and the next piece is asked for before this one plays', async (t) => {
  const { WebSocket } = await import('../desktop/node_modules/ws/wrapper.mjs');
  let page;
  const gateway = createWebGateway({ key: KEY, port: 0, onMessage: async () => null, onStorage: async () => null, onVoiceStatus: (report) => page.status(report) });
  page = createRemoteVoicePage(gateway);
  const port = await gateway.ready;
  const madeHere = [];
  const local = { async sound(text) { madeHere.push(text); return { bytes: wav('server', text), type: 'audio/wav', seconds: 0.01, tookMs: 5 }; } };
  const voice = createRemoteVoice(gateway, local, { voice: () => 'george' });
  const speaker = createSpeaker({ voice, play: (bytes, type, options) => page.play(bytes, type, options), stopPlaying: () => page.stop(), system: { say: async () => undefined, stop: () => undefined } });
  const phone = new WebSocket(`ws://127.0.0.1:${port}/socket`, { headers: { Authorization: `Bearer ${KEY}` } });
  t.after(() => {
    phone.close();
    gateway.close();
  });
  const frames = [];
  const asked = new Map();
  const send = (frame) => phone.send(JSON.stringify(frame));
  phone.on('message', (data) => {
    const frame = JSON.parse(String(data));
    frames.push(frame);
    if (frame.t === 'make') {
      asked.set(frame.id, frame.text);
      setTimeout(() => send({ t: 'made', id: frame.id, ok: true, seconds: 0.01 }), 5);
    } else if (frame.t === 'play' && frame.id !== undefined) setTimeout(() => send({ t: 'voice-status', report: { ended: frame.id } }), 10);
  });
  await new Promise((resolve) => phone.on('open', resolve));
  // A phone without his voice yet: the server makes it.
  send({ t: 'hello', role: 'page', device: { id: 'phone-1', app: true } });
  send({ t: 'voice-claim' });
  await until(() => gateway.voiceClient);
  assert.equal(voice.where, 'here');
  await speaker.say('Good evening.');
  assert.deepEqual(madeHere, ['Good evening.']);
  // Fetched and measured: it says so, and makes every piece from then on; only which to play is sent.
  send({ t: 'makes-voice', on: true });
  await until(() => gateway.voiceMadeThere);
  assert.equal(voice.where, 'there:page:phone-1');
  frames.length = 0;
  await speaker.say('Good evening. Your wrap-up is ready. Want me to read it?');
  assert.deepEqual(madeHere, ['Good evening.']);
  assert.deepEqual([...asked.values()], ['Good evening.', 'Your wrap-up is ready.', 'Want me to read it?']);
  const plays = frames.filter((frame) => frame.t === 'play' && frame.made !== undefined);
  assert.equal(plays.length, 3);
  assert.ok(plays.every((frame) => frame.bytes === undefined));
  // The second piece is asked for before the first is played: a page held up as its first sound starts is making it.
  const at = (test) => frames.findIndex(test);
  assert.ok(at((frame) => frame.t === 'make' && frame.text === 'Your wrap-up is ready.') < at((frame) => frame.t === 'play' && frame.made !== undefined));
  // Its voice let go: the server makes it again.
  send({ t: 'makes-voice', on: false });
  await until(() => !gateway.voiceMadeThere);
  await speaker.say('Good night.');
  assert.deepEqual(madeHere, ['Good evening.', 'Good night.']);
});

test('stopped for an “mm-hmm”, he goes on with what the Mac has already made: none of it’s made again', async (t) => {
  const { gateway, speaker, played, asked, madeHere } = await rig(t, { mac: macVoice, playMs: 150 });
  assert.equal(gateway.voiceClient.keepsPlayed, true);
  const saying = speaker.say('Good evening. Your wrap-up is ready. Want me to read it?');
  await until(() => played.length === 2 && asked.length === 3);
  speaker.pause();
  await wait(60);
  assert.equal(played.length, 2);
  speaker.resume();
  await saying;
  assert.deepEqual(played.slice(2), ['mac:Good evening.', 'mac:Your wrap-up is ready.', 'mac:Want me to read it?']);
  assert.equal(asked.length, 3);
  assert.deepEqual(madeHere, []);
});

test('a page from before it kept what it had played is asked to make the piece again', async (t) => {
  const { gateway, speaker, played, asked } = await rig(t, { mac: macVoice, playMs: 150 });
  gateway.voiceClient.keepsPlayed = false;
  const saying = speaker.say('Good evening. Your wrap-up is ready. Want me to read it?');
  await until(() => played.length === 2 && asked.length === 3);
  speaker.pause();
  speaker.resume();
  await saying;
  assert.deepEqual(played.slice(2), ['mac:Good evening.', 'mac:Your wrap-up is ready.', 'mac:Want me to read it?']);
  assert.deepEqual(asked.map(({ text }) => text).slice(3), ['Good evening.', 'Your wrap-up is ready.']);
});

// ——— whether they sound finished, told by the Mac they're talking into ———

test('the Mac judges the very stretch of what it sent that the server means, with none of it sent back', async (t) => {
  const judged = [];
  const { gateway, link } = await rig(t, { hearTurn: async (samples) => (judged.push(samples), { score: 0.2, ms: 50 }) });
  const asked = [];
  const local = { wanted: null, want(on) { this.wanted = on; }, ask: async () => (asked.push(1), { score: 0.9, ms: 1 }) };
  const turns = createRemoteTurns(gateway, local);
  turns.want(true);
  assert.equal(local.wanted, false, 'the server’s own isn’t loaded for nothing');
  // Counted from the start, taken by the server or not (it isn't listening for the first of it).
  let n = 0;
  const say = (length) => link.audio(Float32Array.from({ length }, () => n++));
  for (let i = 0; i < 20; i += 1) say(1000);
  gateway.openVoice();
  for (let i = 0; i < 20; i += 1) say(1000);
  await until(() => gateway.voiceClient.micSamples === 40000);
  const said = await turns.ask(new Float32Array(5000), { behind: 1500 });
  assert.equal(said.score, 0.2);
  assert.ok(Number.isFinite(said.ms));
  assert.equal(judged[0].length, 5000);
  assert.equal(judged[0][0], 40000 - 1500 - 5000);
  assert.equal(judged[0].at(-1), 40000 - 1500 - 1);
  assert.deepEqual(asked, []);
  // Long gone, or never sent: it says nothing, at once.
  for (let i = 0; i < 300; i += 1) say(1000);
  await until(() => gateway.voiceClient.micSamples === 340000);
  assert.equal(await turns.ask(new Float32Array(5000), { behind: 330000 }), null);
  assert.equal(judged.length, 1);
});

test('a Mac that can’t say, or is too slow, or goes: nothing’s said of it; and one from before is never asked', async (t) => {
  let answer = async () => null;
  const { gateway, link } = await rig(t, { hearTurn: (samples) => answer(samples) });
  let on = true;
  const turns = createRemoteTurns(gateway, { want: () => undefined, ask: async () => 'here' }, { on: () => on });
  link.audio(new Float32Array(16000));
  await until(() => gateway.voiceClient.micSamples === 16000);
  assert.equal(await turns.ask(new Float32Array(8000)), null, 'not loaded yet');
  answer = async () => {
    throw new Error('gone');
  };
  assert.equal(await turns.ask(new Float32Array(8000)), null);
  answer = () => new Promise(() => undefined);
  const from = Date.now();
  assert.equal(await turns.ask(new Float32Array(8000)), null);
  assert.ok(Date.now() - from < 1500);
  on = false;
  assert.equal(await turns.ask(new Float32Array(8000)), null, 'switched off');
  on = true;
  const lost = turns.ask(new Float32Array(8000));
  link.close();
  assert.equal(await lost, null);
  const older = await rig(t);
  let wanted = null;
  const own = createRemoteTurns(older.gateway, { want: (value) => (wanted = value), ask: async () => 'here' });
  own.want(true);
  assert.equal(wanted, true);
  assert.equal(await own.ask(new Float32Array(1)), 'here');
});
