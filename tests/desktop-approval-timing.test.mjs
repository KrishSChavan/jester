/**
 * A yes is the answer to one question, given once it was there to answer (the user, 2026-12-17, after Freefall's
 * BuddyModel approveSettle): it names its question's id, and it began at least half a second after that question
 * appeared; a 👍 held up from before never counts until it's made again. And one thing at a time moves the pointer
 * or types (acting-lock.js, after Freefall's safety/acting.py): a second waits its turn, and the pill says so.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { ACTING_OPS, actingDriver, createActingLock, WAITING_LINE, YOURS_FIRST } from '../desktop/src/main/acting-lock.js';
import { ARM_MS, begunAt, createPoseWatch, spokenMs, tooSoon } from '../desktop/src/main/answer-timing.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { createHermesKit } from '../desktop/src/main/hermes-tools.js';

const electron = `data:text/javascript,
  export const app = {}, BrowserWindow = {}, ipcMain = {};
  export const webContents = { getAllWebContents: () => [] };`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createAssistant } = await import('../desktop/src/main/assistant.js');

const tick = () => new Promise((resolve) => setImmediate(resolve));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** An assistant on a clock of the test's own. */
function clocked({ lock = createActingLock() } = {}) {
  let clock = 100_000;
  const shown = [];
  const pill = [];
  const lines = [];
  const assistant = createAssistant({
    driver: { call: () => Promise.resolve({}) },
    openApp: async () => ({ ok: true, text: '' }),
    activate: async () => undefined,
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true, detail: '' }),
    listen: () => undefined,
    prompt: { show: (text, more, asked) => shown.push({ text, ...more, ...asked }), hide: () => undefined },
    onVoice: (voice) => pill.push(voice.step),
    log: (...parts) => lines.push(parts.join(' ')),
    platform: 'darwin',
    lock,
    now: () => clock
  });
  const asking = async () => {
    while (!assistant.asking) await tick();
  };
  return { assistant, shown, pill, lines, lock, asking, wait: (ms) => (clock += ms), get now() { return clock; } };
}

test('when an answer began: the speech service’s start, else when it came less how long it took to say', () => {
  assert.equal(begunAt({ startedAt: 1200, at: 5000 }), 1200);
  assert.equal(begunAt({ at: 5000, spokenMs: 600 }), 4400);
  assert.equal(begunAt({}, () => 7000), 7000);
  assert.equal(spokenMs('yes go ahead'), 900);
  assert.equal(tooSoon(1000, 1000 + ARM_MS - 1), true);
  assert.equal(tooSoon(1000, 1000 + ARM_MS), false);
  assert.equal(tooSoon(1000, 900, 0), false, 'no arm: any time will do');
});

test('a pose held up fires again and again as one hold, begun when the first of them was', () => {
  const poses = createPoseWatch();
  assert.deepEqual(poses.saw('Thumb_Up', 10_000, 450), { startedAt: 9550, held: false });
  assert.deepEqual(poses.saw('Thumb_Up', 10_450, 450), { startedAt: 9550, held: true });
  assert.deepEqual(poses.saw('Thumb_Up', 10_950, 450), { startedAt: 9550, held: true });
  // Put down, and made again a while later: a new hold.
  assert.deepEqual(poses.saw('Thumb_Up', 13_000, 450), { startedAt: 12_550, held: false });
});

test('a yes in the question’s first half second isn’t taken; one after it is; a no always counts', async () => {
  const j = clocked();
  const answer = j.assistant.confirm('Send “hello” to Dad');
  await j.asking();
  j.wait(200);
  assert.equal(j.assistant.answer(true), false, 'clicked 0.2 s after it went up');
  assert.equal(j.assistant.asking, true);
  assert.equal(j.pill.at(-1), 'That was too quick. Answer again');
  assert.ok(j.lines.some((line) => /too soon \(200 ms after the question\), not taken/.test(line)), j.lines.join('\n'));
  j.wait(400);
  assert.equal(j.assistant.answer(true), true);
  assert.equal(await answer, true);
  // A no, the moment it's asked.
  const refused = j.assistant.confirm('Buy it');
  await j.asking();
  assert.equal(j.assistant.answer(false), true);
  assert.equal(await refused, false);
});

test('an answer names its question: one for another question is never taken for this one', async () => {
  const j = clocked();
  const first = j.assistant.confirm('Delete the draft');
  await j.asking();
  const one = j.shown.at(-1).id;
  assert.match(one, /^q/);
  assert.equal(j.assistant.askedId, one);
  // Another question asked: the first is over, unanswered.
  const second = j.assistant.confirm('Send it');
  assert.equal(await first, false);
  await j.asking();
  const two = j.shown.at(-1).id;
  assert.notEqual(two, one);
  j.wait(2000);
  // The first one's Allow, clicked late on a card of it: not this one's.
  assert.equal(j.assistant.answer(true, { id: one }), false);
  assert.equal(j.assistant.asking, true);
  assert.equal(j.assistant.answer(true, { id: two }), true);
  assert.equal(await second, true);
});

test('said: from when the words began; pushed to talk, from when they came less how long they took', async () => {
  const j = clocked();
  const said = j.assistant.confirm('Send it');
  await j.asking();
  const asked = j.now;
  j.wait(2000);
  // Begun 0.1 s after it went up, though heard 2 s later: on its way before the question was there to hear.
  assert.equal(j.assistant.heard('yes', { startedAt: asked + 100 }), true, 'still his to hear');
  assert.equal(j.assistant.asking, true);
  assert.equal(j.assistant.heard('yes', { startedAt: asked + 700 }), true);
  assert.equal(await said, true);
  // No start given: "yes, go ahead" took about 0.9 s to say.
  const pushed = j.assistant.confirm('Send it');
  await j.asking();
  j.wait(1200);
  j.assistant.heard('yes go ahead');
  assert.equal(j.assistant.asking, true, 'began 0.3 s after the question');
  j.wait(400);
  j.assistant.heard('yes go ahead');
  assert.equal(await pushed, true);
});

test('a 👍 held up from before the question doesn’t answer it until it’s put down and made again', async () => {
  const j = clocked();
  // Thumb up for the volume, repeating every 450 ms.
  j.assistant.gesture('Thumb_Up', { at: j.now, holdMs: 450 });
  const answer = j.assistant.confirm('Send “hello” in Messages');
  await j.asking();
  for (let n = 0; n < 4; n += 1) {
    j.wait(450);
    // Taken by the question (the volume doesn't go up meanwhile), but no yes.
    assert.equal(j.assistant.gesture('Thumb_Up', { at: j.now, holdMs: 450 }), true);
    assert.equal(j.assistant.asking, true, `repeat ${n + 1}`);
  }
  assert.equal(j.pill.at(-1), 'Put your hand down, then 👍 again');
  assert.equal(j.lines.filter((line) => /a 👍 begun/.test(line)).length, 0, 'not logged at each repeat');
  // Put down, made again: a fresh pose, begun well after the question.
  j.wait(1500);
  assert.equal(j.assistant.gesture('Thumb_Up', { at: j.now, holdMs: 450 }), true);
  assert.equal(await answer, true);
});

test('a 👍 begun in the question’s first half second is too soon; 👎 always counts', async () => {
  const j = clocked();
  const answer = j.assistant.confirm('Send it');
  await j.asking();
  // Begun 0.15 s after the question (fired once held 450 ms).
  j.wait(600);
  assert.equal(j.assistant.gesture('Thumb_Up', { at: j.now, holdMs: 450 }), true);
  assert.equal(j.assistant.asking, true);
  assert.equal(j.pill.at(-1), 'That was too quick. Answer again');
  j.wait(10);
  assert.equal(j.assistant.gesture('Thumb_Down', { at: j.now, holdMs: 450 }), true);
  assert.equal(await answer, false);
  // A pose that went to a ringing timer is noted all the same.
  j.assistant.sawPose('Thumb_Up', { at: j.now, holdMs: 450 });
  const next = j.assistant.confirm('Send it');
  await j.asking();
  j.wait(450);
  j.assistant.gesture('Thumb_Up', { at: j.now, holdMs: 450 });
  assert.equal(j.assistant.asking, true, 'still the same hold');
  j.assistant.answer(false);
  assert.equal(await next, false);
});

test('the conversation: a yes begun as he starts asking isn’t one; begun after, it is, with when it began', async () => {
  let time = 5000;
  const answers = [];
  const assistant = { asking: true, running: true, asked: { label: 'Send it', options: [], open: false }, answer: (value, when) => answers.push([value, when]), cancel: () => undefined, reask: () => true };
  const conversation = createConversation({
    chat: async () => ({ say: 'Hello there.', do: '' }),
    speaker: { say: async () => undefined, stop: () => undefined },
    memory: { add: () => undefined, current: () => [], idleFor: () => null, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] },
    knowsYou: () => false,
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: null }) },
    assistant,
    show: () => undefined,
    log: () => undefined,
    now: () => time
  });
  await conversation.ask('Send it');
  await tick();
  time += 2000;
  // Begun 0.2 s into his asking.
  await conversation.heard('Yes.', { startedAt: 5200 });
  assert.deepEqual(answers, []);
  // A no then still counts.
  await conversation.heard('No.', { startedAt: 5250 });
  assert.deepEqual(answers, [[false, { startedAt: 5250 }]]);
  answers.length = 0;
  await conversation.heard('Yes.', { startedAt: 5800 });
  assert.deepEqual(answers, [[true, { startedAt: 5800 }]]);
});

test('the server’s answer to a Mac’s question names it, and says how long ago it began; asked on the server, it’s timed too', () => {
  let clock = 50_000;
  const hands = createRemoteHands({ now: () => clock });
  const sent = [];
  const mac = { id: 1, device: { id: 'mac-1', name: 'Mac' }, send: (frame) => sent.push(frame) };
  hands.join(mac);
  hands.frame(mac, { t: 'hands-state', running: true, asking: true });
  hands.frame(mac, { t: 'hands-ask', label: 'Send it', qid: 'qabc-1' });
  clock += 3000;
  hands.assistant.answer(true, { startedAt: clock - 1200 });
  const answer = sent.find((frame) => frame.op === 'answer');
  assert.equal(answer.qid, 'qabc-1');
  assert.equal(answer.agoMs, 1200);
  assert.equal(answer.yes, true);
  hands.leave(mac);

  // No Mac: asked here, and a yes in its first half second isn't taken.
  const here = createRemoteHands({ now: () => clock });
  const asked = here.assistant.confirm('Run Projector on');
  clock += 100;
  here.assistant.answer(true);
  assert.equal(here.assistant.asking, true);
  clock += 500;
  here.assistant.answer(true);
  return asked.then((yes) => assert.equal(yes, true));
});

test('the Mac sends the question’s id with it to the server', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /listen: \(label, more, asked\) => \(cloudLink\?\.connected \? cloudLink\.ask\(label, more, asked\)/);
  assert.match(main, /id: typeof frame\.qid === 'string'/);
  assert.match(main, /assistant\.gesture\(message\.gesture, pose\)/);
  const { createCloudLink } = await import('../desktop/src/main/cloud-link.js');
  assert.equal(typeof createCloudLink, 'function');
});

// --- one at a time ---

test('the turn: one at a time, the rest wait first come first, and it’s given up however the work ends', async () => {
  const lock = createActingLock();
  const order = [];
  const waits = [];
  let letFirstGo;
  const first = lock.run('your task', () => new Promise((resolve) => (letFirstGo = resolve)).then(() => order.push('first')));
  await tick();
  assert.equal(lock.state.holder, 'your task');
  const second = lock.run('Hermes', async () => {
    order.push('second');
    throw new Error('it broke');
  }, { onWait: (waiting) => waits.push(waiting) });
  const third = lock.run('an app', async () => order.push('third'), { onWait: (waiting) => waits.push(waiting) });
  await tick();
  assert.deepEqual(waits, [{ who: 'Hermes', holder: 'your task' }, { who: 'an app', holder: 'your task' }]);
  assert.equal(lock.state.waiting, 2);
  letFirstGo();
  await first;
  await assert.rejects(second, /it broke/);
  await third;
  assert.deepEqual(order, ['first', 'second', 'third']);
  assert.deepEqual(lock.state, { holder: '', waiting: 0 });
});

test('work of the holder’s, however deep, is the holder’s: it never waits on itself', async () => {
  const lock = createActingLock();
  // A queue made before the turn was had, as assistant.js begin's is.
  let chain = Promise.resolve();
  const done = await lock.run('Hermes', async () => {
    const step = chain.then(async () => {
      await pause(1);
      return lock.run('your task', async () => lock.run('a spoken command', async () => 'moved the window'));
    });
    chain = step;
    return step;
  });
  assert.equal(done, 'moved the window');
});

test('a waiter stopped, or kept waiting too long, gives up; the turn goes on to the next', async () => {
  const lock = createActingLock();
  let release;
  const holder = lock.run('your task', () => new Promise((resolve) => (release = resolve)));
  await tick();
  const stop = new AbortController();
  const stopped = lock.run('Hermes', async () => assert.fail('never begun'), { signal: stop.signal });
  const impatient = lock.run('a spoken command', async () => assert.fail('never begun'), { maxWaitMs: 20 });
  const patient = lock.run('an app', async () => 'mine now');
  stop.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
  await assert.rejects(impatient, { code: 'busy' });
  release();
  await holder;
  assert.equal(await patient, 'mine now');
});

test('a holder that never lets go is let go of: soon after its task’s stopped, or after the longest any may hold', async () => {
  const lines = [];
  const lock = createActingLock({ stoppedGraceMs: 20, holdMostMs: 60, log: (line) => lines.push(line) });
  const stop = new AbortController();
  void lock.run('your task', () => new Promise(() => undefined), { signal: stop.signal });
  await tick();
  stop.abort();
  assert.equal(await lock.run('Hermes', async () => 'Hermes’s turn'), 'Hermes’s turn');
  assert.ok(lines.some((line) => /your task’s turn let go of: its task was stopped/.test(line)), lines.join('\n'));
  void lock.run('an app', () => new Promise(() => undefined));
  await tick();
  assert.equal(await lock.run('a spoken command', async () => 'at last'), 'at last');
  assert.ok(lines.some((line) => /an app’s turn let go of: still held/.test(line)), lines.join('\n'));
});

test('a spoken command’s clicks and keys wait their turn; reading the screen and the volume keys don’t', async () => {
  const lock = createActingLock();
  const calls = [];
  const driver = actingDriver({ call: async (op) => (calls.push(op), { ok: true }) }, { lock, maxWaitMs: 1000 });
  let release;
  const holder = lock.run('Hermes', () => new Promise((resolve) => (release = resolve)));
  await tick();
  const click = driver.call('click', { x: 1, y: 2 });
  await driver.call('snapshot');
  await driver.call('media', { key: 'volumeUp' });
  await driver.call('frontmost');
  assert.deepEqual(calls, ['snapshot', 'media', 'frontmost']);
  release();
  await holder;
  await click;
  assert.deepEqual(calls, ['snapshot', 'media', 'frontmost', 'click']);
  for (const op of ['click', 'move', 'scroll', 'key', 'text', 'act', 'shortcut', 'placeWindow']) assert.ok(ACTING_OPS.has(op), op);
  for (const op of ['snapshot', 'media', 'frontmost', 'focused', 'elementAt']) assert.ok(!ACTING_OPS.has(op), op);
});

test('his task waits its turn behind another’s, with the pill saying so, and Stop while it waits does nothing', async () => {
  const j = clocked();
  let release;
  const other = j.lock.run('Hermes', () => new Promise((resolve) => (release = resolve)));
  await tick();
  let began = false;
  const task = j.assistant.elsewhere('book the table in Chrome', async () => ((began = true), { ok: true, text: 'Booked.' }));
  while (j.pill.at(-1) !== WAITING_LINE) await tick();
  assert.equal(began, false);
  assert.equal(j.assistant.running, true, 'it’s his task, and Stop can reach it');
  release();
  await other;
  assert.deepEqual(await task, { ok: true, text: 'Booked.' });
  assert.equal(began, true);

  // Stopped while it waits: nothing is done, and the next in line still gets its turn.
  let again;
  const another = j.lock.run('Hermes', () => new Promise((resolve) => (again = resolve)));
  await tick();
  let ran = false;
  j.pill.length = 0;
  const stopped = j.assistant.elsewhere('book it again', async () => ((ran = true), { ok: true }));
  while (j.pill.at(-1) !== WAITING_LINE) await tick();
  await j.assistant.cancel();
  assert.equal(await stopped, null);
  again();
  await another;
  assert.equal(ran, false);
  assert.deepEqual(j.lock.state, { holder: '', waiting: 0 });
});

test('another app’s or Hermes’s use_computer takes the turn; stopped while it waits, nothing’s done', async () => {
  const lock = createActingLock();
  const ran = [];
  const tools = createTools({
    run: async (text) => (ran.push({ text, mine: lock.mine }), { outcome: { ok: true, text: 'Done.' } }),
    acting: (work, options) => lock.run('an app using Jester’s tools', work, options)
  });
  const done = await tools.call('use_computer', { task: 'Open Notes' }, { said: '' });
  assert.equal(done.ok, true);
  assert.deepEqual(ran, [{ text: 'Open Notes', mine: true }]);
  let release;
  const holder = lock.run('your task', () => new Promise((resolve) => (release = resolve)));
  await tick();
  const stop = new AbortController();
  const waiting = tools.call('use_computer', { task: 'Open Mail' }, { said: '', signal: stop.signal });
  await tick();
  stop.abort();
  const stopped = await waiting;
  assert.equal(stopped.ok, false);
  assert.equal(stopped.stopped, true);
  assert.match(stopped.text, /nothing was done/);
  assert.equal(ran.length, 1);
  release();
  await holder;

  // Hermes's kit: its computer use has the turn too.
  let mine = null;
  const kit = createHermesKit({
    hands: () => ({ run: async () => ((mine = lock.mine), { outcome: { ok: true, text: 'Done.' } }), busy: false }),
    job: () => ({ chat: 'local', said: 'do it' }),
    tell: () => undefined,
    lock
  });
  assert.equal((await kit.call('use_computer', { task: 'Open Notes' })).ok, true);
  assert.equal(mine, true);
});

// --- review of 2026-12-17: whose turn comes first, Stop, and a wait's stale checks ---

/** A task of his that runs until it's stopped. */
const untilStopped = (signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }), { once: true }));

test('a new command of the user’s isn’t dropped for another app’s task that was waiting: his runs, then the app’s', async () => {
  const j = clocked();
  const order = [];
  // Another app's use_computer, as main.js wires it: the turn as an outsider's, then his tools (voiceRunner → assistant).
  const tools = createTools({
    run: (text) => j.assistant.elsewhere(text, async () => (order.push(text), { ok: true, text: `${text}: done` })).then((outcome) => ({ outcome })),
    acting: (work, options) => j.lock.run('an app using Jester’s tools', work, options)
  });
  const a = j.assistant.elsewhere('task A', untilStopped);
  await pause(5);
  const m = tools.call('use_computer', { task: 'app task M' }, { said: '' });
  await pause(5);
  assert.equal(j.lock.state.waiting, 1, 'the app waits behind his task');
  // His new command: A is stopped, and B takes the turn.
  const b = j.assistant.elsewhere('user command B', async () => (order.push('user command B'), { ok: true, text: 'B done' }));
  assert.deepEqual(await a, { ok: false, cancelled: true });
  assert.deepEqual(await b, { ok: true, text: 'B done' });
  const app = await m;
  assert.equal(app.ok, true, 'the app’s waited its turn, and was done after his');
  assert.deepEqual(order, ['user command B', 'app task M']);
  assert.deepEqual(j.lock.state, { holder: '', waiting: 0 });
});

test('another app with the turn never stops a task of the user’s: its own is given up, said so', async () => {
  const j = clocked();
  let release;
  // The app has the turn, but hasn't begun its task yet (its words still being read).
  const app = j.lock.run('an app', () => new Promise((resolve) => (release = resolve)).then(() => j.assistant.run('do the app’s thing')), { outside: true });
  await pause(5);
  let ran = false;
  const mine = j.assistant.elsewhere('the user’s own', async () => ((ran = true), { ok: true, text: 'Yours.' }));
  while (j.pill.at(-1) !== WAITING_LINE) await tick();
  release();
  assert.deepEqual(await app, { ok: false, text: YOURS_FIRST });
  assert.deepEqual(await mine, { ok: true, text: 'Yours.' });
  assert.equal(ran, true);
  // A question of the app's leaves his own question alone: the app's is a no, his still waits.
  const his = j.assistant.confirm('Send the message to Mom');
  await j.asking();
  const asked = await j.lock.run('an app', () => j.assistant.confirm('Delete the file'), { outside: true });
  assert.equal(asked, false);
  assert.equal(j.assistant.asked?.label, 'Send the message to Mom');
  await j.assistant.cancel();
  assert.equal(await his, false);
});

test('the user’s own wait ahead of another app’s, behind the user’s that came before', async () => {
  const lock = createActingLock();
  const order = [];
  let release;
  const holder = lock.run('first', () => new Promise((resolve) => (release = resolve)));
  await tick();
  const app = lock.run('app', () => order.push('app'), { outside: true });
  const his = lock.run('his', () => order.push('his'), { first: true });
  const spoken = lock.run('spoken', () => order.push('spoken'), { first: true });
  release();
  await Promise.all([holder, app, his, spoken]);
  assert.deepEqual(order, ['his', 'spoken', 'app']);
});

test('Stop stops a spoken key waiting its turn: it’s never pressed after', async () => {
  const j = clocked();
  const sent = [];
  const voice = actingDriver({ call: async (op, params) => (sent.push([op, params?.key]), {}) }, { lock: j.lock });
  const a = j.assistant.elsewhere('compose the email', untilStopped);
  await pause(5);
  const key = voice.call('key', { key: 'return', modifiers: [] }).then(() => 'pressed', (error) => error.name);
  await pause(5);
  await j.assistant.cancel();
  await a;
  assert.equal(await key, 'AbortError');
  await pause(5);
  assert.deepEqual(sent, []);
  // And in a command's scope, Stop ends what's left of it, its turn given up at once.
  const lock = createActingLock();
  const scoped = actingDriver({ call: async (op) => (sent.push([op]), {}) }, { lock });
  let go;
  const command = lock.scope('a spoken command', async () => {
    await scoped.call('key', { key: 'n', modifiers: ['cmd'] });
    await new Promise((resolve) => (go = resolve));
    return scoped.call('text', { text: 'hi' });
  });
  while (!go) await tick();
  assert.equal(lock.state.holder, 'a spoken command');
  assert.equal(lock.stopCommands(), 1);
  assert.deepEqual(lock.state, { holder: '', waiting: 0 });
  go();
  await assert.rejects(command, { name: 'AbortError' });
  assert.deepEqual(sent, [['key']]);
});

test('a spoken command’s words that waited aren’t typed into a password field the task left in front; Return that waited isn’t pressed', async () => {
  const lock = createActingLock();
  let focus = { element: { role: 'AXTextField', secure: false } };
  const sent = [];
  const voice = actingDriver({ call: async (op, params) => (op === 'focused' ? focus : (sent.push(op === 'text' ? params.text : `${op}:${params.key}`), {})) }, { lock });
  const busy = async (work) => {
    let release;
    const holder = lock.run('his task', () => new Promise((resolve) => (release = resolve)));
    await tick();
    const done = work().then(() => 'done', (error) => error.message);
    await tick();
    return { release: async (then) => (then?.(), release(), await holder, done) };
  };
  // The search box when it was said; the password box once the task had its way.
  let held = await busy(() => voice.call('text', { text: 'hello world' }));
  assert.match(await held.release(() => (focus = { element: { role: 'AXSecureTextField', secure: true } })), /password field .* nothing was typed/);
  focus = { secureInput: true, element: { role: 'AXGroup' } };
  held = await busy(() => voice.call('text', { text: 'hello world' }));
  assert.match(await held.release(), /nothing was typed/);
  focus = { element: { role: 'AXTextField', secure: false } };
  held = await busy(() => voice.call('text', { text: 'hello world' }));
  assert.equal(await held.release(), 'done', 'an ordinary field still gets them');
  held = await busy(() => voice.call('key', { key: 'return', modifiers: [] }));
  assert.match(await held.release(), /Return wasn’t pressed/);
  held = await busy(() => voice.call('key', { key: 'down', modifiers: [] }));
  assert.equal(await held.release(), 'done');
  assert.deepEqual(sent, ['hello world', 'key:down']);
  // With nothing else at work, nothing's checked again: it goes as it was said.
  await voice.call('key', { key: 'return', modifiers: [] });
  assert.deepEqual(sent, ['hello world', 'key:down', 'key:return']);
});

test('a spoken command is one turn from its first key to its end: nothing else acts between its steps', async () => {
  const lock = createActingLock();
  const order = [];
  const voice = actingDriver({ call: async (op, params) => (order.push(params?.key || params?.text), {}) }, { lock });
  let next;
  const command = lock.scope('a spoken command', async () => {
    await voice.call('key', { key: 'escape', modifiers: ['ctrl'] });
    await new Promise((resolve) => (next = resolve));
    await voice.call('text', { text: 'Notes' });
    await voice.call('key', { key: 'return', modifiers: [] });
  });
  while (!next) await tick();
  const app = lock.run('an app', async () => order.push('app'), { outside: true });
  await tick();
  next();
  await command;
  await app;
  assert.deepEqual(order, ['escape', 'Notes', 'return', 'app']);
  // His task, begun by a command that's acted already, is the command's: it never waits on it.
  const j = clocked({ lock });
  const keys = actingDriver({ call: async () => ({}) }, { lock });
  const result = await lock.scope('a spoken command', async () => {
    await keys.call('key', { key: 'n', modifiers: ['cmd'] });
    return j.assistant.elsewhere('then the rest', async () => ({ ok: true, text: 'All done.' }));
  });
  assert.deepEqual(result, { ok: true, text: 'All done.' });
});

test('a question card’s Yes names its question; Hermes on the server is Hermes on the Mac too', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  // A card's answer to a question that's over answers nothing (main.js talk-type).
  assert.match(main, /typeof message\.asking === 'string' && message\.asking && askingNow\.get\(sessionOf\(sender\)\.key\)\?\.id !== message\.asking/);
  // The Mac takes the turn as Hermes's for a 'run' the server says is Hermes's, as an outsider.
  assert.match(main, /frame\.by === 'Hermes' \? await actingLock\.run\('Hermes', doing, \{ outside: true/);
  // Each command's clicks and keys one turn; Stop ends the spoken ones too.
  assert.match(main, /voiceRunner\.run = \(text, context\) => actingLock\.scope\('a spoken command'/);
  assert.match(main, /if \(!assistant\.running\) return actingLock\.stopCommands\(\) > 0;/);

  // The server says so in its 'run' frame: Hermes's kit → his conversation's hands → the Mac.
  const sent = [];
  const kit = createHermesKit({
    hands: () => ({ run: async (command, more) => (sent.push(more.by), { outcome: { ok: true, text: 'Done.' } }), busy: false }),
    job: () => ({ chat: 'local', said: 'do it' }),
    tell: () => undefined,
    lock: createActingLock()
  });
  await kit.call('use_computer', { task: 'Open Notes' });
  assert.deepEqual(sent, ['Hermes']);
  const frames = [];
  const remote = createRemoteHands();
  const mac = { id: 1, device: { id: 'mac-1', name: 'Mac' }, send: (frame) => frames.push(frame) };
  remote.join(mac);
  void remote.commands.run('Open Notes', 'open notes', {}, { by: 'Hermes' });
  void remote.commands.run('Open Mail', 'open mail', {}, {});
  await tick();
  const runs = frames.filter((frame) => frame.op === 'run');
  assert.deepEqual(runs.map((frame) => frame.by), ['Hermes', undefined], 'only Hermes’s is said to be');
  remote.leave(mac);
});
