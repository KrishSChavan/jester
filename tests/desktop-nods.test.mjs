import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bargeIn } from '../desktop/src/main/barge-in.js';
import { cutLast } from '../desktop/src/main/brain.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createConversationLog } from '../desktop/src/main/conversation-log.js';
import { createSpeaker } from '../desktop/src/main/speaker.js';
import { fromPhrase } from '../desktop/src/main/voice/phrase.js';
import { wav } from '../desktop/src/main/voice/voices.js';

/*
 * "Mm-hmm" over him: he pauses, and goes on. And what must never be taken for one: "stop", and any answer.
 */
const tick = () => new Promise((resolve) => setImmediate(resolve));
const ticks = async (count = 4) => {
  for (let n = 0; n < count; n += 1) await tick();
};

test('only words that mean “go on” are an acknowledgment; anything else, or anything more, is an interruption', () => {
  for (const said of ['Mm-hmm.', 'Mhm', 'yeah', 'Yeah, yeah.', 'Right.', 'Okay.', 'OK', 'Uh-huh.', 'uh huh', 'Wow!', 'Haha.', 'Ha ha ha', 'Oh, wow.', 'Yeah, okay, right.', 'I see.', 'Got it.', 'Oh my god.', 'That’s crazy.', 'All right.', 'MMHM', 'MMH.', 'EMHM.', 'MM Hum', 'M H M', 'Hmm.', '', '  ', '…']) {
    assert.equal(bargeIn(said), 'acknowledgment', said);
  }
  for (const said of ['Stop.', 'Wait.', 'No.', 'Hold on.', 'No, no.', 'Okay, stop.', 'Yeah, but what about Friday?', 'Right, and then?', 'Okay?', 'Really?', 'Um', 'Uhm.', 'Umm', 'Uh…', 'Hum a tune.', 'Actually', 'Jester.', 'Yeah Jester', 'What?', 'Thanks.', 'Okay so', 'Turn it up.', 'yeah yeah yeah yeah yeah yeah yeah yeah yeah', 'No way.', 'Oh, wait.', 'Right turn']) {
    assert.equal(bargeIn(said), 'interruption', said);
  }
});

const RATE = 24000;
/** Tone, quiet, tone…: [seconds, loud]. */
const sound = (...stretches) => wav(Float32Array.from(stretches.flatMap(([seconds, loud]) => Array.from({ length: Math.round(seconds * RATE) }, (_, n) => (loud ? 0.4 * Math.sin(n / 5) : 0.002)))), RATE);
const lasts = (bytes) => (bytes.length - 44) / 2 / RATE;

test('he takes a line up again from the start of the phrase he was on, and from its beginning when that’s the one', () => {
  const bytes = sound([1, true], [0.2, false], [1.5, true], [0.2, false], [1, true]);
  const second = fromPhrase(bytes, 2.2);
  assert.ok(Math.abs(second.from - 1.17) < 0.01, String(second.from));
  assert.ok(Math.abs(lasts(second.bytes) - 2.73) < 0.01);
  assert.ok(Math.abs(fromPhrase(bytes, 3.6).from - 2.87) < 0.01);
  assert.equal(fromPhrase(bytes, 0.8).from, 0);
  assert.equal(fromPhrase(bytes, 0.8).bytes, bytes);
  // Hardly into a phrase: the one before it.
  assert.equal(fromPhrase(bytes, 1.3).from, 0);
  // Too short a gap is a consonant, and what isn't such a WAV is played whole.
  assert.equal(fromPhrase(sound([1, true], [0.04, false], [1, true]), 1.8).from, 0);
  assert.deepEqual(fromPhrase(new Uint8Array([1, 2, 3]), 1), { bytes: new Uint8Array([1, 2, 3]), from: 0 });
});

/** His own voice and a player of it, with a clock: `play.done()` ends the piece that's playing. */
function studio({ voice = {}, lastsMs = 1000 } = {}) {
  let time = 0;
  const heard = [];
  const made = [];
  let playing = [];
  const speaker = createSpeaker({
    voice: { sound: async (text) => (made.push(text), { bytes: Buffer.from(text), type: 'audio/wav', seconds: lastsMs / 1000, tookMs: 5, ...voice.extra?.(text) }), ...voice },
    play: (bytes, type, options) => new Promise((resolve, reject) => {
      const piece = { text: bytes ? Buffer.from(bytes).toString() : `#${options.made}`, options, resolve, reject };
      heard.push(piece.text);
      playing.push(piece);
    }),
    stopPlaying: () => {
      const over = playing;
      playing = [];
      over.forEach(({ resolve }) => resolve());
      heard.push('(quiet)');
    },
    system: { say: async (text) => void heard.push(`computer: ${text}`), stop: () => undefined },
    now: () => time
  });
  return { speaker, heard, made, get playing() { return playing; },
    pass: (ms) => (time += ms),
    done: async () => {
      time += lastsMs;
      playing.shift()?.resolve();
      await ticks();
    } };
}
const LINE = 'The first is here. The second is here. The third is here.';

test('paused, he’s quiet at once, and goes on from the piece he was on with nothing made again or left out', async () => {
  const s = studio();
  let over = false;
  const saying = s.speaker.say(LINE).then(() => (over = true));
  await ticks();
  await s.done();
  s.pass(500);
  assert.ok(Math.abs(s.speaker.heard() - 0.5) < 0.05, String(s.speaker.heard()));
  assert.equal(s.speaker.pause(), true);
  assert.equal(s.heard.at(-1), '(quiet)');
  s.pass(5000);
  await ticks();
  assert.equal(over, false);
  assert.equal(s.heard.at(-1), '(quiet)', 'nothing more is played while he’s paused');
  assert.ok(Math.abs(s.speaker.heard() - 0.5) < 0.05, 'what’s been heard stands still');
  s.speaker.resume();
  await ticks();
  assert.deepEqual(s.heard.slice(s.heard.indexOf('(quiet)') + 1), ['The second is here.', 'The third is here.']);
  assert.equal(s.playing[0].options.queued, false);
  assert.equal(s.playing[1].options.queued, true);
  await s.done();
  await s.done();
  await saying;
  assert.equal(over, true);
  assert.equal(s.speaker.heard(), null);
  assert.deepEqual(s.made, ['The first is here.', 'The second is here.', 'The third is here.']);
});

test('paused and let go again in the same moment, or twice over, he still says it all', async () => {
  const s = studio();
  const saying = s.speaker.say(LINE);
  await ticks();
  s.speaker.pause();
  s.speaker.resume();
  await ticks();
  s.speaker.pause();
  s.speaker.pause();
  await ticks();
  s.speaker.resume();
  await ticks();
  assert.equal(s.playing[0].text, 'The first is here.');
  await s.done();
  s.speaker.pause();
  await ticks();
  s.speaker.resume();
  await ticks();
  assert.equal(s.playing[0].text, 'The second is here.');
  await s.done();
  // On the last piece too, which nothing follows.
  s.speaker.pause();
  await ticks();
  s.speaker.resume();
  await ticks();
  assert.equal(s.playing[0].text, 'The third is here.');
  await s.done();
  await saying;
});

test('paused before a word of it is ready, he waits; stopped while paused, it’s over', async () => {
  const s = studio();
  const saying = s.speaker.say(LINE);
  s.speaker.pause();
  await ticks(8);
  assert.deepEqual(s.playing, []);
  s.speaker.resume();
  await ticks();
  assert.equal(s.playing[0].text, 'The first is here.');
  s.speaker.pause();
  s.speaker.stop();
  await saying;
  s.speaker.resume();
  await ticks();
  assert.deepEqual(s.playing, []);
});

test('the computer’s own voice can’t be paused: it has no place to go on from', async () => {
  let release;
  const speaker = createSpeaker({ voice: null, play: async () => undefined, stopPlaying: () => undefined, system: { say: () => new Promise((resolve) => (release = resolve)), stop: () => release() } });
  const saying = speaker.say(LINE);
  await ticks();
  assert.equal(speaker.pause(), false);
  speaker.stop();
  await saying;
});

test('paused in the last piece his voice could make, the computer’s waits as well, and says only what’s left', async () => {
  const playing = [];
  const heard = [];
  const speaker = createSpeaker({
    voice: { sound: async (text) => (/second/.test(text) ? null : { bytes: Buffer.from(text), type: 'audio/wav', seconds: 1 }) },
    play: (bytes) => new Promise((resolve) => playing.push({ text: Buffer.from(bytes).toString(), resolve })),
    stopPlaying: () => playing.splice(0).forEach(({ resolve }) => resolve()),
    system: { say: async (text) => void heard.push(`computer: ${text}`), stop: () => undefined }
  });
  const saying = speaker.say(LINE);
  await ticks();
  speaker.pause();
  await ticks();
  assert.deepEqual(heard, []);
  speaker.resume();
  await ticks();
  assert.equal(playing[0].text, 'The first is here.');
  playing.shift().resolve();
  await saying;
  assert.deepEqual(heard, ['computer: The second is here. The third is here.']);
});

test('a piece kept where it’s played is played again from there, and made again where it isn’t kept', async () => {
  for (const keeps of [true, false]) {
    let id = 0;
    const s = studio({ voice: { extra: () => ({ bytes: null, made: (id += 1) }), keeps: () => keeps } });
    const saying = s.speaker.say(LINE);
    await ticks();
    s.pass(600);
    s.speaker.pause();
    s.speaker.resume();
    await ticks(8);
    assert.equal(s.playing[0].text, keeps ? '#1' : '#4');
    assert.equal(s.playing[0].options.near, 0.6);
    assert.equal(s.playing[1].options.near, undefined);
    for (let n = 0; n < 3; n += 1) await s.done();
    await saying;
    assert.equal(s.made.length, keeps ? 3 : 6);
  }
});

/** A conversation with that voice, and a real log of it. */
function talk(t, { known = true, reply, canPause = true, commands = {}, assistant: more = {}, ring = null, work = undefined } = {}) {
  let time = 1_000_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nods-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = studio();
  const memory = createConversationLog({ file: path.join(dir, 'talk.json'), now: () => time });
  const asked = [];
  const shown = [];
  const logged = [];
  const assistant = { asking: false, running: false, answers: [], answer: (yes) => assistant.answers.push(yes), confirm: async () => true, cancel: () => assistant.answers.push('cancelled'), ...more };
  const { pause, resume, heard, ...speaker } = s.speaker;
  const conversation = createConversation({
    chat: async (request) => {
      asked.push(request);
      return reply ? reply(request) : { say: asked.length === 1 ? LINE : 'Something else then.', do: '' };
    },
    speaker: canPause ? s.speaker : speaker,
    memory, recollections: { keep: async () => undefined, relevant: () => [] }, knowsYou: () => known,
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }), ...commands },
    assistant, ring, ...(work ? { work } : {}), show: (voice) => shown.push(voice), now: () => time, log: (...words) => logged.push(words.join(' '))
  });
  const lines = () => memory.entries().map(({ who, text, cut }) => `${who}${cut ? ' (cut)' : ''}: ${text}`);
  return { ...s, get playing() { return s.playing; }, conversation, memory, assistant, asked, shown, logged, lines,
    now: () => time,
    advance: (ms) => (s.pass(ms), (time += ms)),
    /** Their voice over his, surely theirs, before its words are known. */
    over: () => {
      time += 1;
      const startedAt = time;
      conversation.hearing({ startedAt });
      conversation.hearing({ startedAt, interrupt: true, verified: true });
      return startedAt;
    },
    start: async (words = 'Jester, tell me') => {
      const turn = conversation.heard(words);
      await ticks(8);
      assert.ok(s.playing.length, 'he’s speaking');
      return turn;
    } };
}
const DONE = async (j) => {
  for (let n = 0; n < 8 && j.playing.length; n += 1) await j.done();
};

test('“mm-hmm” over him: he pauses at once, goes on where he was, and it’s no turn of the conversation', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  await j.done();
  j.advance(400);
  const startedAt = j.over();
  assert.equal(j.heard.at(-1), '(quiet)');
  assert.equal(j.shown.at(-1).start, true, 'and he’s seen to be listening');
  await ticks();
  assert.equal(j.conversation.heard('Mm-hmm.', { startedAt }), undefined);
  await ticks();
  assert.equal(j.playing[0].text, 'The second is here.');
  assert.deepEqual(j.shown.at(-1), { phase: 'speaking', text: LINE });
  await DONE(j);
  assert.deepEqual(j.lines(), ['you: tell me', `jester: ${LINE}`]);
  assert.equal(j.asked.length, 1);
});

test('a cough or a laugh with no words in it: he goes on. A voice that wasn’t theirs after all: he stays quiet', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  j.conversation.notYours({ startedAt: j.over(), type: 'ended' });
  await ticks();
  assert.equal(j.playing[0]?.text, 'The first is here.');
  j.conversation.notYours({ startedAt: j.over(), type: 'stranger' });
  await ticks();
  assert.deepEqual(j.playing, []);
  assert.equal(j.conversation.speaking, false);
});

test('“stop”, “wait”, “no” and “hold on” always stop him, and nothing starts him again', async (t) => {
  for (const said of ['Stop.', 'Wait.', 'No.', 'Hold on.']) {
    const j = talk(t);
    j.start();
    await ticks(10);
    const startedAt = j.over();
    j.conversation.heard(said, { startedAt });
    await ticks(10);
    assert.equal(j.playing.some(({ text }) => /is here/.test(text)), false, said);
    assert.equal(j.conversation.speaking && !j.playing.length, false, said);
  }
});

test('anything more than a nod is an interruption: only what was heard stays, marked, and his model’s told where he was', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  await j.done();
  j.advance(600);
  const startedAt = j.over();
  j.advance(900);
  j.conversation.heard('Yeah, but what about Friday?', { startedAt });
  await ticks(12);
  assert.deepEqual(j.lines().slice(0, 3), ['you: tell me', 'jester (cut): The first is here. The second—', 'you: Yeah, but what about Friday?']);
  const { history } = j.asked[1];
  assert.equal(history.at(-1).unsaid, 'is here. The third is here.');
  assert.match(cutLast(history), /They talked over you.*You hadn’t yet said: “is here\. The third is here\.”/);
  await DONE(j);
  // Said once: the turn after it is told nothing of it.
  j.conversation.heard('And Saturday?', { startedAt: j.advance(500) });
  await ticks(10);
  assert.equal(cutLast(j.asked[2].history), '');
});

test('the reply still being written goes on being written while he’s paused, and is all said', async (t) => {
  let finish;
  let signal;
  const j = talk(t, { reply: (request) => {
    signal = request.signal;
    request.onFirst('The first is here.');
    return new Promise((resolve) => (finish = resolve));
  } });
  j.start();
  await ticks(10);
  const startedAt = j.over();
  await ticks();
  assert.equal(signal.aborted, false);
  finish({ say: LINE, do: '' });
  await ticks(8);
  assert.deepEqual(j.playing, []);
  j.conversation.heard('Right.', { startedAt });
  await ticks(8);
  await DONE(j);
  assert.deepEqual(j.heard.filter((text) => text !== '(quiet)'), ['The first is here.', 'The first is here.', 'The second is here.', 'The third is here.']);
  assert.deepEqual(j.lines(), ['you: tell me', `jester: ${LINE}`]);
});

test('interrupted while it’s still being written: the writing stops, and what was heard of it is kept', async (t) => {
  const signals = [];
  let finish;
  const j = talk(t, { reply: (request) => {
    signals.push(request.signal);
    if (signals.length > 1) return { say: 'Something else then.', do: '' };
    request.onFirst('The first is here.');
    return new Promise((resolve) => (finish = resolve));
  } });
  j.start();
  await ticks(10);
  j.advance(500);
  const startedAt = j.over();
  j.conversation.heard('What about lunch?', { startedAt });
  assert.equal(signals[0].aborted, true);
  finish({ say: LINE, do: 'open Notes' });
  await ticks(12);
  await DONE(j);
  assert.deepEqual(j.lines(), ['you: tell me', 'jester (cut): The first—', 'you: What about lunch?', 'jester: Something else then.']);
});

test('no words come of it: he isn’t left paused, he stays quiet and listens', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const j = talk(t);
  j.start();
  await ticks(10);
  const startedAt = j.over();
  t.mock.timers.tick(2000);
  // Still talking: the wait's from the last of it.
  j.conversation.hearing({ startedAt });
  t.mock.timers.tick(2000);
  assert.equal(j.memory.entries().at(-1).cut, undefined);
  t.mock.timers.tick(600);
  await ticks(6);
  assert.deepEqual(j.playing, []);
  assert.equal(j.conversation.speaking, false);
  assert.equal(j.shown.at(-1).start, true);
  // And what they'd said, come late, is taken as any interruption is.
  j.conversation.heard('What about lunch?', { startedAt });
  await ticks(10);
  assert.equal(j.lines().filter((line) => line.startsWith('you')).at(-1), 'you: What about lunch?');
});

test('at a short pause a nod is waited on, for what may follow it, and anything else has stopped him there', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  const startedAt = j.over();
  assert.equal(await j.conversation.ordinary('Yeah.', { startedAt }), false);
  await j.conversation.paused('Yeah.', { startedAt });
  await ticks();
  assert.deepEqual(j.playing, []);
  assert.equal(j.memory.entries().at(-1).cut, undefined);
  // And then it's talk as any other: it may end at that pause (Smart Turn).
  assert.equal(await j.conversation.ordinary('Yeah, so I was thinking about lunch.', { startedAt }), true);
  assert.equal(j.memory.entries().at(-1)?.cut ?? true, true);
  assert.equal(j.conversation.speaking, false);
});

test('a nod too short to be sure of before it’s over doesn’t stop him either, nor one on his last word', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  const startedAt = j.advance(10);
  j.conversation.hearing({ startedAt });
  assert.equal(j.conversation.heard('Mm-hmm.', { startedAt }), undefined);
  await ticks();
  assert.equal(j.playing[0].text, 'The first is here.');
  assert.equal(j.heard.includes('(quiet)'), true, 'only from the turn’s own start');
  const last = j.advance(10);
  j.conversation.hearing({ startedAt: last });
  await DONE(j);
  j.conversation.heard('Okay.', { startedAt: last });
  await ticks(8);
  assert.deepEqual(j.lines(), ['you: tell me', `jester: ${LINE}`]);
  // Begun once he'd finished, it's something said to him, as it always was.
  j.conversation.heard('Okay.', { startedAt: j.advance(1500) });
  await ticks(8);
  assert.equal(j.asked.length, 2);
});

test('without a voiceprint, or with a voice that can’t pause, it’s as it was', async (t) => {
  const unknown = talk(t, { known: false });
  unknown.start();
  await ticks(10);
  unknown.conversation.hearing({ startedAt: unknown.advance(5), interrupt: true, verified: false, text: 'Yeah' });
  assert.equal(unknown.playing[0].text, 'The first is here.');
  unknown.conversation.hearing({ startedAt: unknown.advance(5), interrupt: true, verified: false, text: 'Stop' });
  await ticks();
  assert.deepEqual(unknown.playing, []);
  const old = talk(t, { canPause: false });
  old.start();
  await ticks(10);
  const startedAt = old.over();
  await ticks();
  assert.equal(old.conversation.speaking, false);
  old.conversation.heard('Yeah.', { startedAt });
  await ticks(8);
  assert.equal(old.asked.length, 2);
});

/*
 * The part that matters most: "yeah" and "okay" are answers whenever there's anything to answer.
 */
const ANSWERS = ['Yeah.', 'Okay.', 'Sure.', 'Right.', 'Yes.'];

test('a yes to leave he’s asking is a yes, over him as he asks it or after: never only a nod', async (t) => {
  for (const said of ['Yeah.', 'Okay.', 'Sure.', 'Yes.']) {
    const j = talk(t);
    j.assistant.running = true;
    j.assistant.asking = true;
    void j.conversation.ask('Send the email to Sam');
    await ticks(8);
    assert.ok(j.playing.length);
    // Not in the first half second, which is a yes to something else.
    j.advance(900);
    const startedAt = j.over();
    assert.equal(j.logged.some((line) => /paused/.test(line)), false, said);
    await ticks();
    j.conversation.heard(said, { startedAt });
    await ticks(6);
    assert.deepEqual(j.assistant.answers, [true], said);
    assert.equal(j.playing.length, 0, said);
  }
});

test('a nod while he’s talking of something else can’t become leave: neither over him nor held till the question comes', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  const startedAt = j.over();
  // A task asks for leave while he's paused, its question waiting behind what he was saying.
  j.assistant.running = true;
  j.assistant.asking = true;
  void j.conversation.ask('Delete the folder');
  j.conversation.heard('Yeah.', { startedAt });
  await ticks(6);
  assert.deepEqual(j.assistant.answers, []);
  // He finishes what he was saying, then asks.
  for (let n = 0; n < 3; n += 1) await j.done();
  await ticks(6);
  assert.match(j.playing[0].text, /delete the folder/i);
  assert.deepEqual(j.assistant.answers, []);
  j.advance(900);
  const answered = j.over();
  j.conversation.heard('Yeah.', { startedAt: answered });
  await ticks();
  assert.deepEqual(j.assistant.answers, [true]);
});

test('a question in what he’s saying is one “yeah” answers: his model gets it, as it does today', async (t) => {
  for (const said of ANSWERS) {
    for (const [line, pieces] of [['I can do that. Want me to look it up?', 1], ['Want me to look it up? I have the time.', 1], ['Want me to look it up?', 0]]) {
      const j = talk(t, { reply: ({ text }) => ({ say: text === 'tell me' ? line : 'On it.', do: '' }) });
      j.start();
      await ticks(10);
      for (let n = 0; n < pieces; n += 1) await j.done();
      j.advance(700);
      const startedAt = j.over();
      await ticks();
      j.conversation.heard(said, { startedAt });
      await ticks(10);
      assert.equal(j.asked.length, 2, `${said} to “${line}”`);
      assert.equal(j.lines().filter((each) => each.startsWith('you')).at(-1), `you: ${said}`);
    }
  }
});

test('a search waiting on which one they meant takes the word for its answer, with no question mark in what he says', async (t) => {
  const j = talk(t, {
    reply: ({ text }) => (text === 'tell me' ? { say: '', do: 'search for the opening hours' } : { say: 'On it.', do: '' }),
    commands: { run: async () => ({ outcome: { ok: true, text: 'There are two of them. One is in Leeds. The other is in York.', clarification: { goal: 'opening hours', question: 'Which one' } } }) }
  });
  j.start();
  await ticks(12);
  // "On it." first, which a nod is only a nod to.
  await j.done();
  await ticks(8);
  assert.match(j.playing[0].text, /two of them/);
  const startedAt = j.over();
  assert.equal(j.logged.some((line) => /paused/.test(line)), false);
  assert.equal(j.conversation.speaking, false);
  j.conversation.heard('Okay.', { startedAt });
  await ticks(10);
  assert.equal(j.lines().filter((line) => line.startsWith('you')).at(-1), 'you: Okay.');
});

test('work he’s offering is taken up by a yes over the offer', async (t) => {
  const taken = [];
  const work = { answer: async (ids, op) => (taken.push([op, ...ids]), op === 'yes' ? ids.map((id) => ({ id, ask: 'move it', label: 'It' })) : []), run: async () => ({ ok: true, text: 'Moved.' }), finish: async () => undefined, asked: async () => undefined };
  for (const said of ['Yeah.', 'Okay.', 'Yes.']) {
    taken.length = 0;
    const j = talk(t, { work });
    void j.conversation.announce('Two things clash tomorrow. The dentist is at nine. So is the meeting.', { offers: [{ id: 'a', ask: 'move the dentist', label: 'Dentist', kind: 'move' }] });
    await ticks(10);
    assert.ok(j.playing.length, 'he’s speaking');
    const startedAt = j.over();
    assert.equal(j.logged.some((line) => /paused/.test(line)), false, said);
    await ticks();
    j.conversation.heard(said, { startedAt });
    await ticks(12);
    assert.deepEqual(taken, [['yes', 'a']], said);
  }
});

test('a timer ringing: the word turns it off', async (t) => {
  let ringing = true;
  const j = talk(t, { ring: { ringing: () => ringing, stop: () => (ringing = false) } });
  void j.conversation.announce('Your timer is up. The pasta is done. It should come off.');
  await ticks(8);
  assert.ok(j.playing.length);
  j.over();
  assert.equal(j.logged.some((line) => /paused/.test(line)), false);
});

test('a code said aloud is kept nowhere, cut off or not, and what stays private stays so', async (t) => {
  const j = talk(t);
  void j.conversation.aside('Your code is four two seven one nine nine.', { shown: 'A code' });
  await ticks(8);
  const startedAt = j.over();
  j.conversation.heard('What?', { startedAt });
  await ticks(10);
  assert.doesNotMatch(JSON.stringify(j.memory.entries()), /four two seven/);
  assert.doesNotMatch(JSON.stringify(j.asked), /four two seven/);
  assert.doesNotMatch(j.logged.join('\n'), /four two seven/);
  const k = talk(t);
  void k.conversation.announce('Sam wrote. He says the party is off. He is sorry.', { keepLine: 'Sam sent a text.' });
  await ticks(8);
  await k.done();
  const at = k.over();
  k.conversation.heard('What about the food?', { startedAt: at });
  await ticks(10);
  assert.deepEqual(k.lines().slice(0, 2), ['jester (cut): Sam sent a text.', 'you: What about the food?']);
  assert.doesNotMatch(JSON.stringify(k.asked.map(({ history, context, text }) => ({ history, context, text }))), /party is off/);
});

test('cut off, a line keeps whose words it held; and a chat picked up again still says it was cut', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nods-log-'));
  try {
    const log = createConversationLog({ file: path.join(dir, 'a.json') });
    log.add('jester', 'The email says to wire the money today.', { untrusted: true, google: true, card: { kind: 'mail' } });
    assert.equal(log.cut('jester', 'The email says to wire the money today.', 'The email says—'), true);
    const [line] = log.entries();
    assert.deepEqual([line.text, line.untrusted, line.google, line.cut, line.card.kind], ['The email says—', true, true, true, 'mail']);
    assert.equal(log.cut('jester', 'Something he never said.', ''), false);
    log.restore([line], 'other');
    assert.equal(log.entries()[0].cut, true);
    log.add('jester', 'Nobody heard this.');
    log.cut('jester', 'Nobody heard this.', '');
    assert.equal(log.entries().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ——— More than one thing at once ———

test('a yes to what he asked a sentence or two back is still an answer: it took a moment to tell whose voice it was', async (t) => {
  const k = talk(t, { reply: () => ({ say: 'Want me to book it? It’s at seven. It’s free. The weather should hold as well.', do: '' }) });
  k.start();
  await ticks(10);
  await k.done();
  // Begun as the question ended; two short sentences have gone by when it's known to be theirs.
  const began = k.now();
  k.conversation.hearing({ startedAt: began });
  k.advance(700);
  await k.done();
  await k.done();
  k.advance(300);
  k.conversation.hearing({ startedAt: began, interrupt: true, verified: true });
  k.conversation.heard('Yeah.', { startedAt: began });
  await ticks(12);
  assert.equal(k.asked.length, 2, 'his model gets the answer');
  assert.match(k.asked[1].text, /yeah/i);
});

test('a yes to a question that ended his last line, over the next one of the same turn, is an answer', async (t) => {
  for (const verified of [true, false]) {
    const j = talk(t, { reply: () => ({ say: 'Sure. Want me to read it out too?', do: 'open my notes' }), commands: { run: async () => ({ outcome: { ok: true, text: 'Your notes are open now, on the list from this morning.' } }) } });
    j.start('Jester, open my notes');
    await ticks(10);
    for (let n = 0; n < 4 && !/notes are open/.test(j.playing[0]?.text || ''); n += 1) await j.done();
    assert.match(j.playing[0].text, /notes are open/);
    j.advance(100);
    const startedAt = verified ? j.over() : j.now();
    if (!verified) j.conversation.hearing({ startedAt });
    j.advance(300);
    j.conversation.heard('Yeah.', { startedAt });
    await ticks(12);
    assert.equal(j.asked.length, 2, String(verified));
  }
});

test('once what he asked is answered, aloud or by a tap, a nod over how it went is only a nod', async (t) => {
  for (const tapped of [false, true]) {
    let settle;
    let run;
    const j = talk(t, { reply: ({ text }) => (/Sam/.test(text) ? { say: '', do: 'send the email to Sam' } : { say: 'Hm?', do: '' }), commands: { risky: async () => true, run: () => new Promise((resolve) => (run = resolve)) } });
    j.assistant.confirm = (label) => new Promise((resolve) => {
      Object.assign(j.assistant, { asking: true, asked: { label } });
      settle = resolve;
      void j.conversation.ask(label);
    });
    j.assistant.answer = (yes) => {
      Object.assign(j.assistant, { asking: false, asked: null });
      j.conversation.answered(yes);
      settle(yes === true);
    };
    j.conversation.heard('Jester, send the email to Sam', { startedAt: j.now() });
    await ticks(20);
    await DONE(j);
    assert.ok(j.assistant.asking, 'he asks first');
    j.advance(1200);
    if (tapped) j.assistant.answer(true);
    else j.conversation.heard('Yes.', { startedAt: j.now(), unsure: true });
    await ticks(12);
    j.advance(700);
    run({ outcome: { ok: true, text: 'The email to Sam is on its way. He should have it soon.' } });
    await ticks(20);
    assert.match(j.playing[0].text, /on its way/);
    j.advance(500);
    const startedAt = j.over();
    j.conversation.heard('Mm-hmm.', { startedAt });
    await ticks(10);
    assert.match(j.playing[0]?.text || '', /on its way/, `he goes on, ${tapped ? 'tapped' : 'said'}`);
    assert.equal(j.asked.length, 1);
  }
});

test('the pill hidden while he’s paused to hear something: that’s let go, and he isn’t left on pause', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  const startedAt = j.over();
  await ticks();
  j.conversation.dismiss();
  await ticks();
  assert.deepEqual(j.shown.at(-1), { active: false, speaking: true }, 'hidden, and still to be talked over');
  assert.equal(j.playing[0].text, 'The first is here.');
  assert.equal(j.conversation.heard('Mm-hmm.', { startedAt }), undefined);
  await DONE(j);
  assert.deepEqual(j.lines(), ['you: tell me', `jester: ${LINE}`]);
});

test('the orb tapped off while he’s paused: he stays stopped, whatever the sound turns out to be', async (t) => {
  const j = talk(t);
  j.start();
  await ticks(10);
  await j.done();
  const startedAt = j.over();
  await ticks();
  j.conversation.stopListening({ saying: true, startedAt });
  j.conversation.notYours({ startedAt, type: 'ended' });
  await ticks(10);
  assert.deepEqual(j.playing, []);
  assert.match(j.lines().at(-1), /^jester \(cut\): /);
});

test('something else begun while he’s paused for a nod: he waits for it, and “stop” stops him', async (t) => {
  for (const [second, stops] of [['Stop.', true], ['What about lunch?', true], ['Right.', false]]) {
    const j = talk(t);
    j.start();
    await ticks(10);
    j.advance(600);
    const first = j.over();
    j.advance(300);
    const next = j.now();
    j.conversation.hearing({ startedAt: next });
    j.conversation.hearing({ startedAt: next, interrupt: true, verified: true });
    j.conversation.heard('Mm-hmm.', { startedAt: first });
    await ticks(10);
    assert.deepEqual(j.playing, [], `${second}: he doesn’t talk over it`);
    j.conversation.heard(second, { startedAt: next });
    await ticks(10);
    assert.equal(j.lines().some((line) => line.startsWith('jester (cut)')), stops, second);
    if (!stops) assert.equal(j.playing[0].text, 'The first is here.');
  }
});

test('begun while he’s paused in a voice that isn’t surely theirs, or nothing at all, it doesn’t stop him', async (t) => {
  for (const end of ['someone', 'unsure', 'nothing']) {
    const j = talk(t);
    j.start();
    await ticks(10);
    const first = j.over();
    j.advance(300);
    const next = j.now();
    j.conversation.hearing({ startedAt: next });
    if (end === 'nothing') j.conversation.notYours({ startedAt: next, type: 'ended' });
    j.conversation.heard('Mm-hmm.', { startedAt: first });
    await ticks(6);
    if (end === 'someone') j.conversation.notYours({ startedAt: next, type: 'stranger' });
    if (end === 'unsure') j.conversation.heard('pass the salt', { startedAt: next, unsure: true });
    await ticks(10);
    assert.equal(j.playing[0]?.text, 'The first is here.', end);
    assert.equal(j.asked.length, 1, end);
  }
});

test('someone else’s talk going on after a nod keeps him quiet a moment at most', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const j = talk(t);
  j.start();
  await ticks(10);
  const first = j.over();
  j.advance(300);
  const next = j.now();
  j.conversation.hearing({ startedAt: next });
  j.conversation.heard('Mm-hmm.', { startedAt: first });
  await ticks(6);
  assert.deepEqual(j.playing, []);
  for (let second = 0; second < 3; second += 1) {
    t.mock.timers.tick(1000);
    j.conversation.hearing({ startedAt: next });
    await ticks(6);
  }
  assert.equal(j.playing[0]?.text, 'The first is here.');
});
