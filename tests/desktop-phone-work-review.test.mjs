/**
 * The step-4 review's server findings (2026-12-20), each shown failing before its fix: a field tapped screens ago taken
 * for where Return goes (1), a yes heard on the phone answering a question it never said (4), a stop that waited for
 * the question it came during (7), a task stopped while it was being begun (8), open questions that couldn't be
 * answered on the phone (9), an act given up on before the phone's countdown was over (10), and a swipe across a
 * list's row done with nothing asked (12). With the contract's fixes both sides make: A (questions said on the phone
 * carry a number), B (an act's wait, and its `done` believed), C (a read before every act), D (side swipes).
 * Everything with a pretend phone and a scripted model.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { commandWaitMs, createPhoneTasks } from '../desktop/src/main/phone-tasks.js';
import { createPhoneHands } from '../desktop/src/main/phone-hands.js';
import { judgePhone, runPhoneTask, validatePhoneTurn } from '../desktop/src/main/agent/phone-loop.js';
import { CHANGED_WHILE_ASKING } from '../desktop/src/main/agent/loop.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import * as conversation from '../desktop/src/main/conversation.js';

const flush = async (n = 6) => {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A pretend Jester app on the phone, polling the real line (phone-tasks.js): `screens` read in turn (the last one again
 * after), each act answered as `acts` says (all done by default). Every command's op is kept, in order, as `ops`.
 */
function pretendApp(tasks, session, { screens, acts = [] }) {
  const app = { ops: [], acted: [], said: [], told: null };
  let shown = 0;
  app.done = (async () => {
    let done;
    for (;;) {
      const answer = await tasks.handle({ phone: 'p', task: session.id, ...(done ? { done } : {}) });
      done = undefined;
      if (answer.end || answer.gone) {
        app.told = answer;
        return;
      }
      if (!answer.cmd) continue;
      const command = answer.cmd;
      app.ops.push(command.op);
      if (command.op === 'screen') {
        const screen = screens[Math.min(shown, screens.length - 1)];
        shown += 1;
        done = { id: command.id, ok: true, screen };
      } else if (command.op === 'act') {
        app.acted.push({ actions: command.actions, approved: command.approved === true });
        const next = acts.shift();
        done = { id: command.id, ...(typeof next === 'function' ? next(command.actions) : next || { ok: true, done: command.actions.length }) };
      } else {
        app.said.push(command);
        done = { id: command.id, ok: true };
      }
    }
  })();
  return app;
}

/** A model that answers each step from a list, and keeps what it was shown. */
function scripted(replies) {
  const seen = [];
  const model = async (request) => {
    seen.push(request);
    return { json: replies.shift() };
  };
  model.seen = seen;
  return model;
}

/** A pretend session (as the loop sees one), for the loop alone. */
function fakeSession({ screens, acts = [] } = {}) {
  const controller = new AbortController();
  const session = {
    id: 'a'.repeat(32),
    signal: controller.signal,
    overWhy: '',
    get over() {
      return session.overWhy;
    },
    asking: false,
    reads: 0,
    acted: [],
    async screen() {
      session.reads += 1;
      const next = screens.length > 1 ? screens.shift() : screens[0];
      return { ok: true, screen: next };
    },
    async act(actions, { approved = false } = {}) {
      session.acted.push({ actions, approved });
      const next = acts.shift();
      return next || { ok: true, done: actions.length };
    },
    async say() {
      return { ok: true };
    },
    end() {
      session.overWhy = 'ended';
      controller.abort();
    },
    stop() {
      session.overWhy = 'stopped';
      controller.abort();
    }
  };
  return session;
}

const el = (n, kind, label, more = {}) => ({ n, kind, label, x: 10, y: 40 * n, w: 300, h: 40, ...more });
const whatsapp = (elements, more = {}) => ({ app: 'net.whatsapp.WhatsApp', name: 'WhatsApp', width: 390, height: 844, keyboard: true, elements, ...more });
const messages = (elements, more = {}) => ({ app: 'com.apple.MobileSMS', name: 'Messages', width: 390, height: 844, keyboard: true, elements, ...more });

// ——— Finding 1: the field typed in is only the one tapped last on this screen ———

test('finding 1: Search tapped in WhatsApp, then Sam’s chat: Return there is asked about, not taken for a search’s', async () => {
  // The review's repro (scratchpad/review/stalefield.mjs), on the real line to the app.
  const tasks = createPhoneTasks({});
  const session = tasks.open({ caption: 'x' });
  const screens = [
    whatsapp([{ n: 1, kind: 'SearchField', label: 'Search', x: 10, y: 100, w: 370, h: 36 }, { n: 2, kind: 'Cell', label: 'Mom', x: 0, y: 200, w: 390, h: 70 }], { keyboard: false }),
    whatsapp([{ n: 1, kind: 'SearchField', label: 'Search', value: 'Sam', x: 10, y: 100, w: 370, h: 36 }, { n: 2, kind: 'Cell', label: 'Sam', x: 0, y: 200, w: 390, h: 70 }]),
    // In Sam's chat, the composer focused: its label isn't one of the "message" words (some apps say nothing).
    whatsapp([{ n: 1, kind: 'Button', label: 'Back', x: 0, y: 50, w: 60, h: 40 }, { n: 2, kind: 'TextView', label: '', id: 'composer', x: 10, y: 500, w: 300, h: 40 }])
  ];
  const app = pretendApp(tasks, session, { screens });
  const model = scripted([
    { actions: [{ do: 'tap', n: 1 }, { do: 'type', text: 'Sam' }] },
    { actions: [{ do: 'tap', n: 2 }] },
    { actions: [{ do: 'type', text: 'hi' }, { do: 'enter' }] },
    { finish: { success: true, say: 'Sent.' } }
  ]);
  const asked = [];
  const result = await runPhoneTask({ goal: 'text Sam hi on WhatsApp', session, model, confirm: async ({ label }) => (asked.push(label), false), verify: false });
  await app.done;
  assert.deepEqual(asked, ['Send “hi” in WhatsApp on your iPhone?']);
  assert.deepEqual(app.acted.map((one) => one.actions), [[{ do: 'tap', n: 1 }, { do: 'type', text: 'Sam' }], [{ do: 'tap', n: 2 }], [{ do: 'type', text: 'hi' }]], 'Return never pressed');
  assert.equal(result.declined, true);
});

test('finding 1: a search field’s Return is asked about where a Send, or in an app that sends another field, could take it', () => {
  const search = { n: 1, kind: 'SearchField', label: 'Search', x: 10, y: 100, w: 370, h: 36 };
  // The chats list: the search field alone. Return searches.
  const list = whatsapp([search, { n: 2, kind: 'Cell', label: 'Sam', x: 0, y: 200, w: 390, h: 70 }]);
  assert.equal(judgePhone({ do: 'enter' }, list, { field: list.elements[0] }).category, 'browse');
  // In a chat with its own search: the composer is there too, unnamed. Return may send.
  const chat = whatsapp([search, { n: 2, kind: 'TextView', label: '', x: 10, y: 700, w: 300, h: 40 }]);
  assert.equal(judgePhone({ do: 'enter' }, chat, { field: chat.elements[0] }).category, 'sensitive');
  // A Send on screen, in any app.
  const notes = { app: 'com.apple.mobilenotes', name: 'Notes', width: 390, height: 844, keyboard: true, elements: [search, { n: 2, kind: 'Button', label: 'Send', x: 330, y: 700, w: 40, h: 40 }] };
  assert.equal(judgePhone({ do: 'enter' }, notes, { field: notes.elements[0] }).category, 'sensitive');
  const plain = { ...notes, elements: [search] };
  assert.equal(judgePhone({ do: 'enter' }, plain, { field: plain.elements[0] }).category, 'browse');
});

test('finding 1: a field tapped in the reply before isn’t where typing goes once it’s gone from the screen', async () => {
  // The username tapped and typed; the app moved on to its password page by itself, the keyboard up.
  const first = { app: 'com.bank.app', name: 'Bank', width: 390, height: 844, keyboard: false, elements: [el(1, 'TextField', 'Username', { input: true }), el(2, 'Button', 'Continue')] };
  const second = { ...first, keyboard: true, elements: [el(1, 'Button', 'Back'), el(2, 'SecureTextField', 'Password', { input: true, secure: true })] };
  const session = fakeSession({ screens: [first, second] });
  const model = scripted([
    { actions: [{ do: 'tap', n: 1 }, { do: 'type', text: 'krish' }] },
    { actions: [{ do: 'type', text: 'krish2' }] },
    { finish: { success: false, say: 'You’ll need to type your password.' } }
  ]);
  await runPhoneTask({ goal: 'sign in to my bank', session, model, confirm: async () => true, verify: false });
  assert.deepEqual(session.acted.map((one) => one.actions), [[{ do: 'tap', n: 1 }, { do: 'type', text: 'krish' }]], 'nothing typed into the password field');
  assert.match(JSON.parse(model.seen[2].prompt).lastResult.detail, /password or code field is on screen/);
});

test('finding 1: after a yes, Return is pressed only on a screen as it was asked about; what an app shows by itself doesn’t count', async () => {
  const sam = messages([el(1, 'Button', 'Back'), el(2, 'Button', 'Sam'), el(3, 'TextField', 'iMessage', { input: true, value: 'on my way' })]);
  // While they were asked, the phone went to Mom's chat: the same app, the same kind of box.
  const mom = messages([el(1, 'Button', 'Back'), el(2, 'Button', 'Mom'), el(3, 'TextField', 'iMessage', { input: true, value: 'call me' })]);
  const moved = fakeSession({ screens: [sam, mom, mom] });
  const model = scripted([{ actions: [{ do: 'enter' }] }, { finish: { success: false, say: 'Not sent.' } }]);
  await runPhoneTask({ goal: 'text Sam on my way', session: moved, model, confirm: async () => true, verify: false });
  assert.deepEqual(moved.acted, [], 'Return not pressed in another chat');
  assert.equal(JSON.parse(model.seen[1].prompt).lastResult.detail, CHANGED_WHILE_ASKING);
  // A message come in meanwhile is only what the screen shows: the same place, and Return is pressed, approved.
  const later = messages([el(1, 'Button', 'Back'), el(2, 'Button', 'Sam'), el(3, 'TextField', 'iMessage', { input: true, value: 'on my way' }), el(4, 'StaticText', 'Sam: where are you?')]);
  const same = fakeSession({ screens: [sam, later, later] });
  await runPhoneTask({ goal: 'text Sam on my way', session: same, model: scripted([{ actions: [{ do: 'enter' }] }, { finish: { success: true, say: 'Sent.' } }]), confirm: async () => true, verify: false });
  assert.deepEqual(same.acted, [{ actions: [{ do: 'enter' }], approved: true }]);
});

// ——— Findings 4 and 9: what's heard on the phone answers only the question it said (the contract's A) ———

test('finding 4: a yes heard on the phone is taken only for the question said there, by its number, once', async () => {
  const tasks = createPhoneTasks();
  const task = tasks.open();
  const heard = [];
  task.onHeard((...got) => heard.push(got));
  // The loop is asking, but nothing was said on the phone (asked on the Mac, or in the chat): nobody's answer.
  task.asking = true;
  assert.deepEqual(await tasks.handle({ task: task.id, said: 'yes', ask: 1 }), { ok: true });
  assert.deepEqual(heard, []);
  // Said on the phone, with its number.
  void task.say('Tap “Send” in Messages on your iPhone?', { ask: true });
  assert.deepEqual(await tasks.handle({ task: task.id }), { ok: true, cmd: { id: 1, op: 'say', text: 'Tap “Send” in Messages on your iPhone?', ask: 1 } });
  await tasks.handle({ task: task.id, said: 'yes' });
  await tasks.handle({ task: task.id, said: 'yes', ask: 2 });
  assert.deepEqual(heard, [], 'no number, or another one: not this question’s');
  await tasks.handle({ task: task.id, said: 'no', ask: 1 });
  assert.deepEqual(heard, [['no', '']]);
  await tasks.handle({ task: task.id, said: 'yes', ask: 1 });
  assert.equal(heard.length, 1, 'one answer to a question');
  // The next question: a late yes meant for the one before is let go.
  void task.say('Tap “Delete” in Notes on your iPhone?', { ask: true });
  await tasks.handle({ task: task.id, said: 'yes', ask: 1 });
  assert.equal(heard.length, 1);
  // Its question over (answered on the card): its number is too late.
  task.asking = false;
  task.asking = true;
  await tasks.handle({ task: task.id, said: 'yes', ask: 2 });
  assert.equal(heard.length, 1);
  task.end();
});

test('finding 9: an open question said on the phone is answered there in the user’s own words', async () => {
  const tasks = createPhoneTasks();
  const task = tasks.open();
  const heard = [];
  task.onHeard((...got) => heard.push(got));
  task.asking = true;
  void task.say('Which Sam?', { ask: true, open: true, options: ['Sam Lee', 'Sam Ortiz', 'Sam Wu', 'Sam Day', 'Sam Fox'] });
  assert.deepEqual(await tasks.handle({ task: task.id }), { ok: true, cmd: { id: 1, op: 'say', text: 'Which Sam?', ask: 1, open: true, options: ['Sam Lee', 'Sam Ortiz', 'Sam Wu', 'Sam Day'] } });
  // A yes is no answer to it; nor are no words.
  await tasks.handle({ task: task.id, said: 'yes', ask: 1 });
  await tasks.handle({ task: task.id, said: 'answer', ask: 1, text: '   ' });
  assert.deepEqual(heard, []);
  assert.deepEqual(await tasks.handle({ task: task.id, said: 'answer', ask: 1, text: '  the\nOrtiz   one ' }), { ok: true });
  assert.deepEqual(heard, [['answer', 'the Ortiz one']]);
  // At most 200 characters of it are taken; and an answer to a yes-or-no question isn't one.
  void task.say('Which one?', { ask: true, open: true });
  await tasks.handle({ task: task.id, said: 'answer', ask: 2, text: 'x'.repeat(500) });
  assert.equal(heard[1][1].length, 200);
  void task.say('Tap “Send”?', { ask: true });
  await tasks.handle({ task: task.id, said: 'answer', ask: 3, text: 'yes please' });
  assert.equal(heard.length, 2);
  task.end();
});

test('finding 9: the loop listens for the phone’s answer while it asks a question only the user can settle', async () => {
  const people = messages([el(1, 'Cell', 'Sam Lee'), el(2, 'Cell', 'Sam Ortiz')]);
  const session = fakeSession({ screens: [people] });
  let askingThen = null;
  const model = scripted([{ ask: { question: 'Which Sam?', options: ['Sam Lee', 'Sam Ortiz'], about: 'which Sam' } }, { finish: { success: true, say: 'Opened Sam Ortiz.' } }]);
  await runPhoneTask({ goal: 'open my chat with Sam', session, model, confirm: async () => true, inquire: async () => ((askingThen = session.asking), 'Sam Ortiz'), verify: false });
  assert.equal(askingThen, true);
  assert.equal(session.asking, false, 'and stops when it’s answered');
});

test('findings 4 and 9: his server takes what the phone heard only for the question it said there; “never mind” is no answer', async () => {
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const work = main.slice(main.indexOf('async function phoneWork('), main.indexOf('async function mediaFor('));
  // Said on the phone with its number (open questions with their options), and only that question answered from there.
  assert.match(work, /session\.say\(label, \{ ask: true \}\)/);
  assert.match(work, /session\.say\(question, \{ ask: true, open: true, options \}\)/);
  assert.match(work, /if \(!asked \|\| !saidThere \|\| asked\.label !== saidThere\) return;/);
  assert.match(work, /if \(asked\.open\) hands\.assistant\.answer\(takesBack\(text\) \? null : text\);/);
  assert.equal(typeof conversation.takesBack, 'function');
  assert.equal(conversation.takesBack('oh never mind'), true);
  assert.equal(conversation.takesBack('stop'), true);
  assert.equal(conversation.takesBack('Sam Ortiz'), false);
  // Their words are never logged.
  assert.doesNotMatch(work, /log\([^)]*\btext\b/);
});

// ——— Finding 7: a stop ends the task's wait on its question at once, and the question with it ———

test('finding 7: “stop” said on the phone during the task’s question ends the task at once, not when the question gives up', async () => {
  // The review's repro (scratchpad/review/stuck.mjs): the question would wait on; the stop comes 30 ms in.
  const tasks = createPhoneTasks({});
  const session = tasks.open({ caption: 'x' });
  const screen = whatsapp([{ n: 1, kind: 'TextField', label: 'Message', value: 'hi', x: 10, y: 700, w: 300, h: 40, input: true }, { n: 2, kind: 'Button', label: 'Send', x: 330, y: 700, w: 40, h: 40 }]);
  const app = pretendApp(tasks, session, { screens: [screen] });
  const started = Date.now();
  const confirm = () => {
    setTimeout(() => void tasks.handle({ task: session.id, said: 'stop' }), 30);
    return new Promise((resolve) => setTimeout(() => resolve(false), 1500));
  };
  const result = await runPhoneTask({ goal: 'send hi', session, model: scripted([{ actions: [{ do: 'tap', n: 2 }] }]), confirm, verify: false });
  assert.ok(Date.now() - started < 1000, `over at once, not after the question’s wait (${Date.now() - started} ms)`);
  assert.equal(result.cancelled, true);
  await app.done;
  assert.deepEqual(app.acted, [], 'Send never tapped');

  // The same for a question only the user can settle, stopped from its card (session.stop).
  const other = tasks.open({ caption: 'y' });
  const people = messages([el(1, 'Cell', 'Sam Lee'), el(2, 'Cell', 'Sam Ortiz')]);
  const second = pretendApp(tasks, other, { screens: [people] });
  const begun = Date.now();
  const inquire = () => {
    setTimeout(() => other.stop(), 30);
    return new Promise((resolve) => setTimeout(() => resolve('Sam Lee'), 1500));
  };
  const stopped = await runPhoneTask({ goal: 'open my chat with Sam', session: other, model: scripted([{ ask: { question: 'Which Sam?', options: ['Sam Lee', 'Sam Ortiz'] } }]), confirm: async () => true, inquire, verify: false });
  assert.ok(Date.now() - begun < 1000, `over at once (${Date.now() - begun} ms)`);
  assert.equal(stopped.cancelled, true);
  await second.done;
});

test('finding 7: a task’s question in its chat goes with the task, so what’s said or typed next isn’t taken for its answer', async () => {
  const asks = [];
  const settled = [];
  const remote = createRemoteHands({ onAsk: (label, chat, more) => asks.push([label, chat, more]), onSettled: (chat) => settled.push(chat), armMs: 0 });
  const hands = remote.for('chat-1', () => 'chat-1');
  const task = new AbortController();
  const answer = hands.assistant.confirm('Tap “Send” in Messages on your iPhone?', { here: true, quiet: true, signal: task.signal });
  assert.equal(hands.assistant.asking, true);
  task.abort();
  assert.equal(await answer, false);
  assert.equal(hands.assistant.asking, false, 'no question left open');
  assert.deepEqual(settled, ['chat-1'], 'the chat is told it’s over');
  const which = new AbortController();
  const open = hands.assistant.inquire({ question: 'Which Sam?', options: ['Sam Lee', 'Sam Ortiz'], here: true, signal: which.signal });
  which.abort();
  assert.equal(await open, null);
  assert.equal(hands.assistant.asking, false);
  // A task already over asks nothing.
  const before = asks.length;
  assert.equal(await hands.assistant.confirm('Tap “Send”?', { here: true, signal: task.signal }), false);
  assert.equal(asks.length, before);
  // Answered first, the task's end later changes nothing.
  const later = new AbortController();
  const yes = hands.assistant.confirm('Tap “Post”?', { here: true, signal: later.signal });
  hands.assistant.answer(true);
  assert.equal(await yes, true);
  later.abort();
  assert.equal(hands.assistant.asking, false);
});

// ——— Finding 8: a task is stoppable from the moment it's asked for ———

test('finding 8: a task called off while its phone is still being asked to begin it never begins', async () => {
  const tasks = createPhoneTasks();
  const phones = createPhoneHands({ tasks, taskedMs: 400 });
  const page = { id: 1, role: 'page', macWindow: false, agent: 'JesterPhone/1.7', device: { id: 'phone-1-abcdef', name: 'Krish’s iPhone', app: true }, activeAt: 0, tasks: [] };
  page.message = (message) => void (message.type === 'jester/phone-task' && page.tasks.push(message));
  assert.ok(phones.told(page, { type: 'jester/phone-hands', kinds: {}, held: {}, uses: [], helper: { installed: true, paired: true } }));
  const stop = new AbortController();
  const begun = phones.startTask({ caption: 'Reply to Sam', signal: stop.signal });
  await flush();
  assert.equal(page.tasks.length, 1);
  const started = Date.now();
  stop.abort();
  const got = await begun;
  assert.ok(Date.now() - started < 200, 'at once, not when the page’s wait is up');
  assert.deepEqual(got, { ok: false, text: '', cancelled: true });
  assert.equal(tasks.list().length, 0, 'its task is over');
  // The app, polling for it after all, is told it's over.
  assert.deepEqual(await tasks.handle({ task: page.tasks[0].task }), { ok: true, end: true });
  // The page's late yes changes nothing.
  assert.equal(phones.tasked(page, { task: page.tasks[0].task, ok: true }), false);
  // Called off before it's asked: the phone isn't even told.
  assert.deepEqual(await phones.startTask({ caption: 'x', signal: stop.signal }), { ok: false, text: '', cancelled: true });
  assert.equal(page.tasks.length, 1);
});

test('finding 8: his server registers a phone task’s stop before it asks the phone to begin it', async () => {
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const work = main.slice(main.indexOf('async function phoneWork('), main.indexOf('async function mediaFor('));
  const registered = work.indexOf('phoneWorks.set(key, mine);');
  const released = work.indexOf('hands?.assistant?.phoneTask?.(() => mine.stop())');
  const asked = work.indexOf('await phoneHands.startTask({ caption, device, signal: calledOff.signal })');
  assert.ok(registered > 0 && released > 0 && asked > 0);
  assert.ok(registered < asked && released < asked, 'the card’s Stop and a spoken stop work while it’s being begun');
  assert.match(work, /if \(more\.signal\?\.aborted\) mine\.stop\(\);/);
  assert.match(work, /if \(calledOff\.signal\.aborted\) \{\n\s+session\.stop\(\);/);
  // The card's Stop stops one still being begun too.
  const stopWork = main.slice(main.indexOf('async function stopWork('), main.indexOf('// ——— Any app on his iPhone'));
  assert.match(stopWork, /going\.stop\(\);/);
  assert.doesNotMatch(stopWork, /going\.session\.stop\(\)/);
});

// ——— Finding 10: an act's wait is the phone's worst case, and its `done` is believed (the contract's B) ———

test('finding 10: a risky step gets the phone’s worst case; steps done before the helper went or the phone locked are kept', async () => {
  // Helper 12 s, lock check 3 s, the warning up to 12 s, the countdown 3 s, the tap: about 36 s for one risky tap.
  assert.equal(commandWaitMs({ op: 'act', actions: [{ do: 'tap', n: 1 }] }), 45_000);
  assert.ok(commandWaitMs({ op: 'act', actions: [{ do: 'open', app: 'Notes' }] }) >= 36_000);
  assert.equal(commandWaitMs({ op: 'act', actions: [{ do: 'tap', n: 1 }, { do: 'wait', s: 4 }] }), 20_000 + 2 * 25_000 + 4_000);
  const notes = { app: 'com.apple.mobilenotes', name: 'Notes', width: 390, height: 844, keyboard: false, elements: [el(1, 'Button', 'New Note'), el(2, 'TextView', 'Note', { input: true })] };
  const helper = fakeSession({ screens: [notes], acts: [{ ok: false, done: 1, helper: 'unreachable', error: 'The helper stopped answering.' }] });
  const went = await runPhoneTask({ goal: 'write milk in a note', session: helper, model: scripted([{ actions: [{ do: 'tap', n: 2 }, { do: 'type', text: 'milk' }] }]), confirm: async () => true, verify: false });
  assert.equal(went.helper, 'unreachable');
  assert.equal(went.actions, 1);
  assert.deepEqual(went.did, ['Tapped “Note” in Notes']);
  const locked = fakeSession({ screens: [notes], acts: [{ ok: false, done: 1, locked: true }] });
  const gone = await runPhoneTask({ goal: 'write milk in a note', session: locked, model: scripted([{ actions: [{ do: 'tap', n: 2 }, { do: 'type', text: 'milk' }] }]), confirm: async () => true, verify: false });
  assert.equal(gone.locked, true);
  assert.equal(gone.actions, 1);
  assert.deepEqual(gone.did, ['Tapped “Note” in Notes']);
});

// ——— Finding 12: a swipe across a list's row is asked about (the contract's D) ———

test('finding 12: a swipe left or right across a list’s row is asked about first, and done after a yes only to the same row', async () => {
  // The phone swipes across the middle row (y 422 of 844), from 20 % to 80 % of the width.
  const row = (n, label, y) => ({ n, kind: 'Cell', label, x: 0, y, w: 390, h: 80 });
  const inbox = { app: 'com.apple.mobilemail', name: 'Mail', width: 390, height: 844, keyboard: false, elements: [el(1, 'Button', 'Edit'), row(2, 'Bob, Invoice for December', 380), row(3, 'Ann, Lunch?', 460)] };
  const left = judgePhone({ do: 'swipe', dir: 'left' }, inbox);
  assert.equal(left.category, 'sensitive');
  assert.equal(left.question, 'Swipe left across “Bob, Invoice for December” in Mail on your iPhone? It may delete or archive it.');
  assert.equal(judgePhone({ do: 'swipe', dir: 'right' }, inbox).category, 'sensitive');
  assert.equal(judgePhone({ do: 'swipe', dir: 'up' }, inbox).category, 'browse', 'scrolling is reading');
  // No row in the middle: paging through photos.
  const photo = { ...inbox, app: 'com.apple.mobileslideshow', name: 'Photos', elements: [el(1, 'Image', 'Photo, December 3'), el(2, 'Button', 'Share')] };
  assert.equal(judgePhone({ do: 'swipe', dir: 'left' }, photo).category, 'browse');
  // Only first in a reply: the steps before it would change what's in the middle.
  assert.throws(() => validatePhoneTurn({ actions: [{ do: 'swipe', dir: 'up' }, { do: 'swipe', dir: 'left' }] }, inbox), /A swipe left or right can only be the first step/);
  assert.equal(validatePhoneTurn({ actions: [{ do: 'swipe', dir: 'up' }, { do: 'swipe', dir: 'up' }] }, inbox).actions.length, 2);

  // No: nothing swiped.
  const no = fakeSession({ screens: [inbox] });
  const asked = [];
  const declined = await runPhoneTask({ goal: 'clean up my inbox', session: no, model: scripted([{ actions: [{ do: 'swipe', dir: 'left' }] }]), confirm: async ({ label }) => (asked.push(label), false), verify: false });
  assert.deepEqual(asked, [left.question]);
  assert.deepEqual(no.acted, []);
  assert.equal(declined.declined, true);
  // Yes, and another mail came in meanwhile, moving Bob's down: Ann's would be swiped now, so nothing is.
  const moved = { ...inbox, elements: [el(1, 'Button', 'Edit'), row(2, 'Cat, New mail', 380), row(3, 'Bob, Invoice for December', 460)] };
  const shifted = fakeSession({ screens: [inbox, moved, moved] });
  const model = scripted([{ actions: [{ do: 'swipe', dir: 'left' }] }, { finish: { success: false, say: 'The list moved.' } }]);
  await runPhoneTask({ goal: 'archive Bob’s invoice', session: shifted, model, confirm: async () => true, verify: false });
  assert.deepEqual(shifted.acted, []);
  assert.equal(JSON.parse(model.seen[1].prompt).lastResult.detail, CHANGED_WHILE_ASKING);
  // Yes, and Bob's still there: swiped, with the user's OK.
  const yes = fakeSession({ screens: [inbox, inbox, { ...inbox, elements: [el(1, 'Button', 'Edit'), row(2, 'Ann, Lunch?', 380)] }] });
  const done = await runPhoneTask({ goal: 'archive Bob’s invoice', session: yes, model: scripted([{ actions: [{ do: 'swipe', dir: 'left' }] }, { finish: { success: true, say: 'Archived.' } }]), confirm: async () => true, verify: false });
  assert.deepEqual(yes.acted, [{ actions: [{ do: 'swipe', dir: 'left' }], approved: true }]);
  assert.equal(done.ok, true);
});

test('contracts D and E: the phone’s Cancel of a swipe across a row, or of a tap on an unmarked spot, is answered plainly', async () => {
  const inbox = { app: 'com.apple.mobilemail', name: 'Mail', width: 390, height: 844, keyboard: false, elements: [el(1, 'Button', 'Edit')] };
  const said = async (risky, actions) => {
    const session = fakeSession({ screens: [{ ...inbox, jpeg: 'AAAA' }], acts: [{ ok: false, done: 0, cancelled: true, risky }] });
    const result = await runPhoneTask({ goal: 'x', session, model: scripted([{ actions }]), confirm: async () => true, see: true, verify: false });
    assert.equal(result.declined, true);
    return result.say;
  };
  assert.equal(await said('Swipe left across a list row', [{ do: 'swipe', dir: 'left' }]), 'Okay, I didn’t swipe across that row.');
  assert.equal(await said('Swipe right across a list row', [{ do: 'swipe', dir: 'right' }]), 'Okay, I didn’t swipe across that row.');
  assert.equal(await said('Tap an unmarked spot', [{ do: 'tap_at', x: 200, y: 600, what: 'the archive icon' }]), 'Okay, I didn’t tap that spot.');
  assert.equal(await said('Tap Send', [{ do: 'tap', n: 1 }]), 'Okay, I didn’t tap Send.');
});

// ——— The contract's C: the phone keeps no screen past an act, so one's read before every act ———

test('contract C: a screen is read before every act, after the steps before a question and after its yes too', async () => {
  const tasks = createPhoneTasks({});
  const session = tasks.open({ caption: 'x' });
  const thread = messages([el(1, 'Button', 'Back'), el(2, 'TextField', 'iMessage', { input: true })], { keyboard: false });
  const typed = messages([el(1, 'Button', 'Back'), el(2, 'TextField', 'iMessage', { input: true, value: 'hi' })]);
  const app = pretendApp(tasks, session, { screens: [thread, typed, typed, messages([el(1, 'Button', 'Back'), el(2, 'TextField', 'iMessage', { input: true })])] });
  const asked = [];
  const result = await runPhoneTask({ goal: 'say hi to Sam', session, model: scripted([{ actions: [{ do: 'tap', n: 2 }, { do: 'type', text: 'hi' }, { do: 'enter' }] }, { finish: { success: true, say: 'Sent.' } }]), confirm: async ({ label }) => (asked.push(label), true), verify: false });
  await app.done;
  assert.deepEqual(asked, ['Send “hi” in Messages on your iPhone?']);
  assert.equal(result.ok, true);
  assert.deepEqual(app.ops, ['screen', 'act', 'screen', 'screen', 'act', 'screen']);
  assert.ok(app.ops.every((op, index) => op !== 'act' || app.ops[index - 1] === 'screen'));
  assert.deepEqual(app.acted.at(-1), { actions: [{ do: 'enter' }], approved: true });
});
