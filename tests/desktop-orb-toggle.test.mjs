// His orb as a toggle (the user, 2026-12-08: "if he is NOT listening clicking the orb should have him start and if he
// IS then make him stop"): on the phone, in his window and on the pill. A stop mid-sentence answers what was said.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createConversation } from '../desktop/src/main/conversation.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { dockStatus } from '../desktop/src/home/phone.js';

function rig({ chat = null } = {}) {
  let clock = Date.parse('2026-12-08T15:00:00Z');
  const shown = [];
  const entries = [];
  const asked = [];
  const assistant = { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, async confirm() { return true; }, async inquire() { return null; } };
  const conversation = createConversation({
    chat: async (request) => (asked.push(request.text), chat ? chat(request) : { say: 'Sure.', do: '' }),
    speaker: { say: async () => undefined, stop: () => undefined },
    memory: {
      add: (who, text) => entries.push({ who, text }),
      take: () => false,
      current: () => entries.map((entry) => ({ ...entry })),
      idleFor: () => 0,
      startNew: () => [],
      clear: () => undefined
    },
    recollections: { keep: async () => undefined, relevant: () => [], forget: () => undefined },
    knowsYou: () => true,
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }) },
    assistant,
    abilities: () => ({ computer: 'Mac' }),
    show: (frame) => shown.push(frame),
    now: () => clock
  });
  return { conversation, shown, entries, asked, assistant, pass: (ms) => (clock += ms), at: () => clock };
}

test('the orb says whether he’s listening: from a tap, until its time is up', () => {
  const j = rig();
  assert.equal(j.conversation.listening, false, 'at rest');
  j.conversation.listenNow({ ms: 12000 });
  assert.equal(j.conversation.listening, true);
  j.pass(11000);
  assert.equal(j.conversation.listening, true);
  j.pass(1500);
  assert.equal(j.conversation.listening, false, 'its time ran out, as the orb’s did');
});

test('tapped while listening with nothing said: he stops, and what’s said after isn’t his', async () => {
  const j = rig();
  j.conversation.listenNow({ ms: 12000 });
  j.pass(800);
  assert.equal(j.conversation.stopListening(), false, 'nothing was being said');
  assert.deepEqual(j.shown.at(-1), { active: false });
  assert.equal(j.conversation.listening, false);
  assert.equal(j.conversation.busy, false, 'so a mic the tap opened can close');
  j.pass(500);
  assert.equal(j.conversation.heard('what time is it', { startedAt: j.at() }), undefined, 'let pass: the tap’s window is shut');
  assert.deepEqual(j.asked, []);
});

test('tapped mid-sentence: what was being said is still his, and answered; nothing begun after it is', async () => {
  const j = rig();
  j.conversation.listenNow({ ms: 12000 });
  j.pass(400);
  const began = j.at();
  j.conversation.hearing({ startedAt: began });
  j.pass(1600);
  assert.equal(j.conversation.listening, true);
  // main.js asks the speech service what's being said (speech.utterance), and says so.
  assert.equal(j.conversation.stopListening({ saying: true, startedAt: began }), true, 'they were saying something');
  // The orb waits on those words a moment, listening still.
  assert.deepEqual(j.shown.at(-1), { active: true, start: true, hold: 4000 });
  j.pass(300);
  await j.conversation.heard('what time is it in Tokyo', { startedAt: began });
  assert.deepEqual(j.asked.length, 1, 'answered');
  assert.match(j.asked[0], /what time is it in Tokyo/);
  j.pass(20000);
  assert.equal(j.conversation.heard('and in London?', { startedAt: j.at() }), undefined, 'and once: the next thing isn’t his');
  assert.equal(j.asked.length, 1);
});

test('listening on for an answer after he’s spoken: a tap stops that too', async () => {
  const j = rig();
  j.conversation.listenNow({ ms: 12000 });
  await j.conversation.heard('what time is it', { startedAt: j.at() });
  assert.equal(j.asked.length, 1);
  // Spoken, he listens on for what's said next (knowsYou).
  assert.equal(j.conversation.listening, true);
  j.pass(1000);
  assert.equal(j.conversation.stopListening(), false);
  assert.equal(j.conversation.listening, false);
  j.pass(500);
  assert.equal(j.conversation.heard('and tomorrow?', { startedAt: j.at() }), undefined, 'no longer listened on for');
});

test('a sound that turned out to be nobody’s, after a stop, takes the orb down', () => {
  const j = rig();
  j.conversation.listenNow({ ms: 12000 });
  const began = j.at() + 100;
  j.pass(100);
  j.conversation.hearing({ startedAt: began });
  assert.equal(j.conversation.stopListening({ saying: true, startedAt: began }), true);
  j.conversation.notYours({ startedAt: began });
  assert.deepEqual(j.shown.at(-1), { active: false });
  assert.equal(j.conversation.listening, false);
});

test('thinking isn’t listening: a tap then starts him listening again (main.js talkNow), not a stop', async () => {
  // His model never answers: he's thinking about it for as long as the test looks.
  const j = rig({ chat: () => new Promise(() => undefined) });
  j.conversation.listenNow({ ms: 12000 });
  assert.equal(j.conversation.listening, true);
  j.conversation.heard('what time is it', { startedAt: j.at() });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.ok(j.shown.some((frame) => frame.phase === 'heard'), 'heard, and thinking about it');
  assert.equal(j.conversation.listening, false, 'not listening while thinking');
  // So a tap listens: listenNow, as from talkNow.
  j.conversation.listenNow({ ms: 12000 });
  assert.equal(j.conversation.listening, true);
});

test('the phone’s caption says "Tap to stop" while he listens', () => {
  const settings = { enabled: true };
  assert.equal(dockStatus({ settings, desktop: { continuous: {} } }).caption, 'Tap to talk');
  const hearing = dockStatus({ settings, desktop: { continuous: {} } }, { hearing: true });
  assert.equal(hearing.caption, 'Tap to stop');
  assert.equal(hearing.hearing, true);
  assert.equal(dockStatus({ settings, desktop: { continuous: { listening: true, wanted: true } } }, { hearing: true }).listen, 'on', 'its ring still says listening for his name is on');
  // Off or asleep, there's nothing to stop.
  assert.equal(dockStatus({ settings: { enabled: false } }, { hearing: true }).caption, 'Off');
});

test('a Mac’s pill clicked reaches his server as a tap on his orb, for that computer', () => {
  const taps = [];
  const hands = createRemoteHands({ onOrbTap: (computer) => taps.push(computer) });
  const client = { id: 7, role: 'mac', device: { id: 'mac-studio', name: 'Krish’s Mac' }, send: () => undefined };
  hands.join(client);
  hands.frame(client, { t: 'orb-tap' });
  assert.equal(taps.length, 1);
  assert.equal(taps[0].id, 'mac-studio');
  // Not from a client that isn't a computer of theirs.
  hands.frame({ id: 8 }, { t: 'orb-tap' });
  assert.equal(taps.length, 1);
});

test('main.js: every orb goes through orbTapped, the pill’s through the server when in the cloud', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /case 'jester\/talk-now':\s*return orbTapped\(sender\);/);
  assert.match(main, /createStopButton\(\{ onStop: stopAutomation, onHide: hidePill, onOrb: pillTapped, onAim: pillAimed \}\)/);
  assert.match(main, /function pillTapped\(\) \{\s*if \(cloudTarget\) \{[^}]*cloudLink\?\.send\(\{ t: 'orb-tap' \}\)/);
  assert.match(main, /if \(!cloudTarget && session\?\.conversation\?\.listening\) return stopTalking\(session\);/);
  assert.match(main, /if \(saying\) speech\?\.cut\(\);/);
  // One chat across devices: the pill's × and tap reach the chat going on, not a session of the Mac's own id.
  assert.match(main, /onPillHidden: \(computer\) => dismissed\(macSession\(computer\)\?\.conversation\)/);
  // The × ends a command begun with the shortcut or a gesture as well, on the Mac itself.
  assert.match(main, /function hidePill\(\) \{[^}]*\}\);[^}]*\}\);\s*\/\/[^\n]*\n\s*engineHost\?\.voice\('cancel'\);/);
  assert.match(main, /const macChat = \(computer\) => \(ONE_CHAT \? 'local' : computer\?\.id \|\| 'local'\);/);
  assert.match(main, /return sessions\.get\(macChat\(computer\)\);/);
});

test('his window’s orb is clicked to talk, claiming his ears only in a browser', () => {
  const home = fs.readFileSync(new URL('../desktop/src/home/home.js', import.meta.url), 'utf8');
  assert.match(home, /\$\('orb'\)\.addEventListener\('click', async \(\) => \{\s*if \(phone\.on\) return;\s*if \(!globalThis\.jesterWeb\?\.macWindow\) globalThis\.jesterWeb\?\.claim\?\.\(\);\s*const reply = await chrome\.runtime\.sendMessage\(\{ type: 'jester\/talk-now' \}\)/);
});

// ——— After the review, 2026-12-08 ———

test('stopped while words are being said, by the speech service’s word: those words are his; the rest of the breath, begun after, isn’t', async () => {
  const j = rig();
  j.conversation.listenNow({ ms: 12000 });
  const began = j.at() + 300;
  // Not even seen by hearing() (he'd just spoken, say): the speech service still knows it's going on.
  j.pass(2000);
  assert.equal(j.conversation.stopListening({ saying: true, startedAt: began }), true);
  assert.equal(j.conversation.busy, true, 'its words are waited for: a mic the tap opened stays open');
  const answering = j.conversation.heard('what time is it in Tokyo', { startedAt: began });
  // What they went on saying, cut off by the tap and begun again just after (backdated a little), its words in while
  // he's still on the first: not his.
  const tail = j.conversation.heard('and that’s all I wanted', { startedAt: began + 500 });
  assert.equal(tail, undefined);
  await answering;
  assert.equal(j.asked.length, 1, 'the words up to the tap, answered, and only those');
  assert.match(j.asked[0], /Tokyo/);
});

test('a stop whose words turn out to be nobody’s stops waiting for them', () => {
  const j = rig();
  j.conversation.listenNow({ ms: 12000 });
  const began = j.at() + 100;
  j.pass(1000);
  j.conversation.stopListening({ saying: true, startedAt: began });
  assert.equal(j.conversation.busy, true);
  j.conversation.notYours({ startedAt: began });
  assert.equal(j.conversation.busy, false, 'nothing more to wait for');
  assert.deepEqual(j.shown.at(-1), { active: false });
});

test('mid-task, a stop takes the listening down too (it sends a frame), so the next tap listens rather than stopping', () => {
  const j = rig();
  j.assistant.running = true;
  j.conversation.listenNow({ ms: 12000 });
  assert.equal(j.conversation.listening, true);
  assert.equal(j.conversation.stopListening(), false);
  assert.deepEqual(j.shown.at(-1), { active: false }, 'the orb and pill are told');
  assert.equal(j.conversation.listening, false);
});

test('a sound left over from before (listening reset mid-word) doesn’t make a later stop wait for words', () => {
  const j = rig();
  j.conversation.listenNow({ ms: 12000 });
  j.conversation.hearing({ startedAt: j.at() + 50 });
  j.conversation.reset();
  j.pass(30_000);
  j.conversation.listenNow({ ms: 12000 });
  assert.equal(j.conversation.stopListening({ saying: false }), false);
  assert.deepEqual(j.shown.at(-1), { active: false });
  assert.equal(j.conversation.busy, false);
});

test('main.js: a stop asks the speech service what’s being said, and the lock screen is tidied as he starts', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /const startedAt = speech\?\.utterance \?\? null;\s*const saying = session\.conversation\.stopListening\(\{ saying: startedAt !== null, startedAt: startedAt \?\? undefined \}\);/);
  assert.match(main, /await live\.ready\(\);\s*livelySafe\(liveReconcile\);/);
  const speech = fs.readFileSync(new URL('../desktop/src/main/speech.js', import.meta.url), 'utf8');
  assert.match(speech, /get utterance\(\) \{\s*return listener && soundAt > 0 && Date\.now\(\) - soundAt < UTTERANCE_MS/);
});

// ——— The pill's ×, 2026-12-25: "make sure that also makes him stop listening" ———

test('hidden with its × mid-sentence: what was being said is dropped, his name in it or not, and he’s called again by the next', async () => {
  for (const text of ['what time is it in Tokyo', 'Jester, what time is it in Tokyo']) {
    const j = rig();
    j.conversation.listenNow({ ms: 12000 });
    j.pass(400);
    const began = j.at();
    j.conversation.hearing({ startedAt: began });
    j.pass(1000);
    j.conversation.dismiss();
    assert.equal(j.conversation.listening, false);
    assert.equal(j.conversation.busy, false, 'so a mic the tap opened can close');
    assert.deepEqual(j.shown.at(-1), { active: false });
    const frames = j.shown.length;
    j.pass(300);
    j.conversation.hearing({ startedAt: began });
    j.conversation.woken({ startedAt: began });
    await j.conversation.paused(text, { startedAt: began, afterMs: 300 });
    assert.equal(j.conversation.heard(text, { startedAt: began }), undefined);
    assert.deepEqual([j.asked, j.shown.length], [[], frames], text);
    j.pass(2000);
    assert.equal(j.conversation.heard('and in London?', { startedAt: j.at() }), undefined, 'nor what’s said next without his name');
    await j.conversation.heard('Jester, what time is it in Paris', { startedAt: j.at() });
    assert.equal(j.asked.length, 1);
    assert.match(j.asked[0], /Paris/);
  }
});

test('hidden with its × while he’s thinking: the answer still comes, and nothing takes his face down', async () => {
  let answer;
  const j = rig({ chat: () => new Promise((resolve) => (answer = resolve)) });
  const turn = j.conversation.heard('Jester, what time is it', { startedAt: j.at() });
  for (let i = 0; i < 20 && !answer; i++) await new Promise((resolve) => setImmediate(resolve));
  j.pass(500);
  const frames = j.shown.length;
  j.conversation.dismiss();
  assert.equal(j.shown.length, frames);
  answer({ say: 'Noon.', do: '' });
  await turn;
  assert.ok(j.entries.some((entry) => entry.text === 'Noon.'));
});
