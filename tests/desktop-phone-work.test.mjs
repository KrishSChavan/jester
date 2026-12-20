/**
 * Step 4 (2026-12-20): his brain on the server works any app on the user's iPhone by touch, through Jester's iPhone
 * app and the helper on the phone. The line to the app (phone-tasks.js, POST /phone-task), the phone page's part
 * (phone-hands.js, web/shim.js), the loop that decides each tap (agent/phone-loop.js), and the brain's tool (work_phone).
 * Everything with a pretend phone: no network but a gateway on this machine's loopback, no model but a scripted one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { commandWaitMs, createPhoneTasks, PHONE_TASK_BYTES, PHONE_TASK_WAITS, QUIET_WORDS, TASK_ID } from '../desktop/src/main/phone-tasks.js';
import { createPhoneHands, NO_PHONE_TASK } from '../desktop/src/main/phone-hands.js';
import { HELPER_WORDS, judgePhone, LOCKED_WORDS, NEVER_TYPED, phoneOutcome, QUIET_SAY, runPhoneTask, screenOf, validatePhoneTurn } from '../desktop/src/main/agent/phone-loop.js';
import { phoneScreenText } from '../desktop/src/main/agent/phone-prompt.js';
import { NOT_SHOWN_YET, NOTHING_CHANGED_FINISH, UNSURE_DONE } from '../desktop/src/main/agent/loop.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';
import { leadIn } from '../desktop/src/main/conversation.js';
import { toolItem, workLabel } from '../desktop/src/main/work-cards.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';

const flush = async (n = 6) => {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** A clock that moves only when told, with the timers it's given run in order as it passes them. */
function fakeClock() {
  let at = 1_000_000;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => at,
    setTimer: (fn, ms) => {
      seq += 1;
      timers.set(seq, { fn, due: at + ms });
      return seq;
    },
    clearTimer: (id) => void timers.delete(id),
    async advance(ms) {
      const end = at + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, timer]) => timer.due <= end).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
        if (!next) break;
        timers.delete(next[0]);
        at = next[1].due;
        next[1].fn();
        await flush();
      }
      at = end;
      await flush();
    }
  };
}

/** Whether a promise has settled yet, without waiting for it. */
async function settled(promise) {
  let done = false;
  promise.then(() => (done = true), () => (done = true));
  await flush();
  return done;
}

const SCREEN = { app: 'com.apple.mobilenotes', name: 'Notes', width: 390, height: 844, keyboard: false, elements: [{ n: 1, kind: 'Button', label: 'New Note', x: 330, y: 780, w: 44, h: 44 }] };

// ——— The line to the app (phone-tasks.js) ———

test('a task’s id can’t be guessed; a poll is held until there’s a command, and answered with it', async () => {
  const clock = fakeClock();
  const tasks = createPhoneTasks({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const one = tasks.open({ caption: 'Making a note', phone: 'phone-1' });
  const two = tasks.open({ caption: 'Another' });
  assert.match(one.id, TASK_ID);
  assert.notEqual(one.id, two.id);
  // Held, with nothing to do.
  const held = tasks.handle({ phone: 'phone-1', task: one.id });
  assert.equal(await settled(held), false);
  // A command comes: the held poll is answered with it.
  const read = one.screen({ picture: true });
  assert.deepEqual(await held, { ok: true, cmd: { id: 1, op: 'screen', picture: true } });
  assert.equal(await settled(read), false, 'waiting for its result');
  // Its result comes with the next poll, which is held in turn.
  const next = tasks.handle({ phone: 'phone-1', task: one.id, done: { id: 1, ok: true, screen: SCREEN } });
  assert.deepEqual(await read, { ok: true, screen: SCREEN });
  // Nothing for 20 s: told to poll again.
  await clock.advance(PHONE_TASK_WAITS.pollMs);
  assert.deepEqual(await next, { ok: true, wait: true });
  // The same result again (a retry after a dropped line) is let go: its command is settled.
  const again = tasks.handle({ phone: 'phone-1', task: one.id, done: { id: 1, ok: true, screen: SCREEN } });
  const act = one.act([{ do: 'tap', n: 1 }], { approved: true });
  assert.deepEqual(await again, { ok: true, cmd: { id: 2, op: 'act', actions: [{ do: 'tap', n: 1 }], approved: true } });
  void tasks.handle({ phone: 'phone-1', task: one.id, done: { id: 2, ok: true, done: 1 } });
  assert.deepEqual(await act, { ok: true, done: 1 });
  // An id in either case is the same task (the phone takes either; it's sent lowercase).
  assert.equal(one.id, one.id.toLowerCase());
  assert.deepEqual(await tasks.handle({ task: one.id.toUpperCase(), said: 'yes' }), { ok: true });
});

test('a command given in a poll that never reached the app is given again; each command has its own wait', async () => {
  const clock = fakeClock();
  const tasks = createPhoneTasks({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const task = tasks.open();
  const actions = [{ do: 'tap', n: 1 }, { do: 'type', text: 'milk' }, { do: 'wait', s: 3 }];
  // 20 s, 25 s an action (the phone's worst case for a risky one: the contract's B), and the wait.
  assert.equal(commandWaitMs({ op: 'act', actions }), 20_000 + 3 * 25_000 + 3_000);
  assert.equal(commandWaitMs({ op: 'screen' }), 20_000);
  assert.equal(commandWaitMs({ op: 'say' }), 5_000);
  const act = task.act(actions);
  const first = await tasks.handle({ task: task.id });
  assert.equal(first.cmd.op, 'act');
  // Polled again without its result: the same command, not the next.
  const second = await tasks.handle({ task: task.id });
  assert.deepEqual(second, first);
  await clock.advance(commandWaitMs({ op: 'act', actions }) - 1);
  assert.equal(await settled(act), false);
  // The app keeps polling meanwhile (or the task would be over for its quiet).
  await clock.advance(1);
  const late = await act;
  assert.equal(late.ok, false);
  assert.equal(late.timeout, true);
});

test('“stop” heard on the phone ends the task at once: its poll is told so, then it’s gone', async () => {
  const clock = fakeClock();
  const tasks = createPhoneTasks({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const task = tasks.open();
  const held = tasks.handle({ task: task.id });
  const read = task.screen();
  assert.equal((await held).cmd.op, 'screen');
  assert.deepEqual(await tasks.handle({ task: task.id, said: 'stop' }), { ok: true });
  assert.equal(task.signal.aborted, true);
  assert.equal(task.over, 'stopped');
  assert.equal((await read).over, 'stopped', 'what was waiting on the phone is answered, with no result');
  assert.deepEqual(await tasks.handle({ task: task.id }), { ok: true, end: true });
  assert.deepEqual(await tasks.handle({ task: task.id }), { ok: false, gone: true });
  // A poll held when it's stopped is told at once.
  const other = tasks.open();
  const waiting = tasks.handle({ task: other.id });
  assert.deepEqual(await tasks.handle({ task: other.id, said: 'stop' }), { ok: true });
  assert.deepEqual(await waiting, { ok: true, end: true });
  // A stop for a task that's over (the lock screen's Stop after the app was opened again): never an error.
  assert.deepEqual(await tasks.handle({ task: task.id, said: 'stop' }), { ok: false, gone: true });
  assert.deepEqual(await tasks.handle({ task: 'f'.repeat(32), said: 'stop' }), { ok: false, gone: true });
  assert.deepEqual(await tasks.handle({ task: 'nonsense' }), { ok: false, gone: true });
  assert.equal((await tasks.handle(['not', 'one'])).status, 400);
});

test('a yes or a no heard on the phone goes to the task only while it asks; a word it doesn’t listen for is refused', async () => {
  const tasks = createPhoneTasks();
  const task = tasks.open();
  const heard = [];
  task.onHeard((word) => heard.push(word));
  assert.deepEqual(await tasks.handle({ task: task.id, said: 'yes', ask: 1 }), { ok: true });
  assert.deepEqual(heard, [], 'nothing asked: nobody’s answer');
  task.asking = true;
  void task.say('Tap “Send”?', { ask: true });
  await tasks.handle({ task: task.id, said: 'no', ask: 1 });
  assert.deepEqual(heard, ['no']);
  assert.equal((await tasks.handle({ task: task.id, said: 'delete everything' })).ok, false);
  task.end();
});

test('the app quiet for 30 s ends the task, unless a command it was given is still within its own wait', async () => {
  const clock = fakeClock();
  const tasks = createPhoneTasks({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const quiet = tasks.open();
  const read = quiet.screen();
  await clock.advance(PHONE_TASK_WAITS.quietMs);
  assert.equal(quiet.over, 'quiet');
  assert.equal(quiet.signal.reason.message, QUIET_WORDS);
  assert.equal((await read).over, 'quiet');
  assert.deepEqual(await tasks.handle({ task: quiet.id }), { ok: true, end: true }, 'its next poll is told it’s over');

  const busy = tasks.open();
  const act = busy.act([{ do: 'tap', n: 1 }, { do: 'wait', s: 10 }, { do: 'enter' }]);
  await tasks.handle({ task: busy.id });
  // The app is busy with it (a countdown, a wait), and can't poll: its 30 s don't end the task.
  await clock.advance(PHONE_TASK_WAITS.quietMs);
  assert.equal(busy.over, '');
  await clock.advance(commandWaitMs({ op: 'act', actions: [{}, { do: 'wait', s: 10 }, {}] }) - PHONE_TASK_WAITS.quietMs);
  assert.equal((await act).timeout, true);
  await clock.advance(PHONE_TASK_WAITS.quietMs);
  assert.equal(busy.over, 'quiet');
});

test('the task ended by his brain tells the phone its own line; a poll whose line went is let go', async () => {
  const tasks = createPhoneTasks();
  const task = tasks.open();
  const gone = new AbortController();
  const dropped = tasks.handle({ task: task.id }, { signal: gone.signal });
  gone.abort();
  assert.deepEqual(await dropped, { ok: true, wait: true });
  // What's sent next isn't lost in the line that went.
  const said = task.say('Tapping Send.');
  assert.deepEqual(await tasks.handle({ task: task.id }), { ok: true, cmd: { id: 1, op: 'say', text: 'Tapping Send.' } });
  void tasks.handle({ task: task.id, done: { id: 1, ok: true } });
  assert.deepEqual(await said, { ok: true });
  const held = tasks.handle({ task: task.id });
  task.end('Sent “On my way” to Sam.');
  assert.deepEqual(await held, { ok: true, end: true, say: 'Sent “On my way” to Sam.' });
  assert.deepEqual(await tasks.handle({ task: task.id }), { ok: false, gone: true });
});

// ——— POST /phone-task (web-gateway.js) ———

const KEY = 'k'.repeat(32);
function poster(port) {
  return (body, headers = {}, { abortAfter = 0 } = {}) => new Promise((resolve, reject) => {
    let answered = false;
    const request = http.request({ host: '127.0.0.1', port, path: '/phone-task', method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (response) => {
      answered = true;
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text || '{}') }));
    });
    request.on('error', (err) => (answered ? undefined : abortAfter ? resolve({ aborted: true }) : reject(err)));
    request.end(body);
    if (abortAfter) setTimeout(() => request.destroy(), abortAfter);
  });
}

test('/phone-task: his key as a bearer token, JSON of at most 3 MB, the answer’s status kept; a line that goes lets its poll go', async () => {
  const asked = [];
  let released = null;
  const gateway = createWebGateway({
    key: KEY,
    port: 0,
    onMessage: () => undefined,
    onStorage: () => undefined,
    onPhoneTask: (body, { signal }) => {
      asked.push(body);
      if (body.hold) return new Promise((resolve) => signal.addEventListener('abort', () => (released = true, resolve({ ok: true, wait: true }))));
      if (body.bad) return { ok: false, status: 400, error: 'That wasn’t a phone task’s.' };
      return { ok: true, cmd: { id: 1, op: 'screen', picture: false } };
    }
  });
  const port = await gateway.ready;
  const post = poster(port);
  const auth = { authorization: `Bearer ${KEY}` };
  try {
    assert.equal((await post(JSON.stringify({ task: 'a' }))).status, 401);
    assert.equal((await post(JSON.stringify({ task: 'a' }), { authorization: 'Bearer wrong' })).status, 401);
    assert.equal(asked.length, 0);
    const ok = await post(JSON.stringify({ phone: 'p', task: 'a' }), auth);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { ok: true, cmd: { id: 1, op: 'screen', picture: false } });
    assert.deepEqual(asked, [{ phone: 'p', task: 'a' }]);
    const bad = await post(JSON.stringify({ bad: true }), auth);
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body, { ok: false, error: 'That wasn’t a phone task’s.' }, 'the status isn’t in the body');
    assert.equal((await post('not json', auth)).status, 400);
    assert.equal((await post('[1]', auth)).status, 400);
    // A screen's picture fits; more than 3 MB doesn't.
    const picture = JSON.stringify({ task: 'a', done: { id: 1, ok: true, screen: { jpeg: 'A'.repeat(PHONE_TASK_BYTES - 200) } } });
    assert.equal((await post(picture, auth)).status, 200);
    // Refused with 413 as soon as it's too long, and the line closed: a client still sending may see the line reset
    // before it reads the 413 (measured 2026-12-20 under load), which is refused all the same.
    const big = await post(JSON.stringify({ task: 'a', pad: 'A'.repeat(PHONE_TASK_BYTES) }), auth).catch((err) =>
      ['ECONNRESET', 'EPIPE'].includes(err?.code) ? { status: 413, reset: true } : Promise.reject(err)
    );
    assert.equal(big.status, 413);
    // A held poll whose app goes: let go here too.
    const gone = await post(JSON.stringify({ task: 'a', hold: true }), auth, { abortAfter: 60 });
    assert.equal(gone.aborted, true);
    for (let i = 0; i < 50 && !released; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(released, true);
  } finally {
    gateway.close();
  }
  const none = createWebGateway({ key: KEY, port: 0, onMessage: () => undefined, onStorage: () => undefined });
  try {
    assert.equal((await poster(await none.ready)(JSON.stringify({ task: 'a' }), auth)).status, 404, 'no phone tasks here: not found');
  } finally {
    none.close();
  }
});

// ——— The phone's page (phone-hands.js) ———

let clients = 0;
function phonePage(phones, { helper = { installed: true, paired: true }, answer = () => ({ ok: true }), tell = true } = {}) {
  const page = { id: ++clients, role: 'page', macWindow: false, agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0) JesterPhone/1.7', device: { id: `phone-${clients}-abcdef`, name: 'Krish’s iPhone', app: true }, activeAt: 0, tasks: [] };
  page.message = (message) => {
    if (message.type !== 'jester/phone-task') return;
    page.tasks.push(message);
    const reply = answer(message);
    if (reply) setImmediate(() => phones.tasked(page, { type: 'jester/phone-tasked', task: message.task, ...reply }));
  };
  if (tell) assert.ok(phones.told(page, { type: 'jester/phone-hands', kinds: {}, held: {}, uses: ['flashlight'], ...(helper ? { helper } : {}) }));
  return page;
}

test('a phone page says whether the helper is on it; a task is begun on it, and its at-once answer is the page’s alone', async () => {
  const tasks = createPhoneTasks();
  const phones = createPhoneHands({ tasks, taskedMs: 200 });
  assert.equal(phones.helper(), null, 'no phone page: nothing to say');
  assert.deepEqual(await phones.startTask({ caption: 'x' }), { ok: false, text: NO_PHONE_TASK });
  const old = phonePage(phones, { helper: null });
  assert.deepEqual(phones.helper(), { installed: false, paired: false, name: 'Krish’s iPhone', id: old.device.id }, 'an app from before step 4: no helper');
  phones.gone(old);
  const page = phonePage(phones);
  assert.equal(phones.helper().installed, true);
  assert.equal(phones.list()[0].helper.paired, true);
  const started = await phones.startTask({ caption: 'Reply to Sam on WhatsApp' });
  assert.equal(started.ok, true);
  assert.equal(page.tasks.length, 1);
  assert.deepEqual(page.tasks[0], { type: 'jester/phone-task', task: started.session.id, caption: 'Reply to Sam on WhatsApp' });
  assert.equal(started.session.over, '');
  // Another page can't answer for it, nor a task nobody began.
  const other = phonePage(phones, { helper: { installed: true, paired: false }, answer: () => null });
  assert.equal(phones.tasked(other, { task: started.session.id, ok: true }), false);
  assert.equal(phones.tasked(page, { task: 'f'.repeat(32), ok: true }), false);
  started.session.end();
});

test('a task the page turns down, or doesn’t answer, is over before it begins, with why', async () => {
  const tasks = createPhoneTasks();
  const phones = createPhoneHands({ tasks, taskedMs: 50 });
  phonePage(phones, { answer: () => ({ ok: false, why: 'Jester’s helper isn’t on this iPhone.' }) });
  const refused = await phones.startTask({ caption: 'x' });
  assert.deepEqual(refused, { ok: false, text: 'Jester’s helper isn’t on this iPhone.' });
  assert.equal(tasks.list().length, 0, 'its task is ended');
  const quiet = createPhoneHands({ tasks, taskedMs: 50 });
  phonePage(quiet, { answer: () => null });
  const unanswered = await quiet.startTask({ caption: 'x' });
  assert.equal(unanswered.ok, false);
  assert.match(unanswered.text, /didn’t answer/);
  // A page that goes while it's asked: answered for it, with nothing.
  const going = createPhoneHands({ tasks, taskedMs: 5000 });
  const page = phonePage(going, { answer: () => null });
  const begun = going.startTask({ caption: 'x' });
  await flush();
  going.gone(page);
  assert.equal((await begun).ok, false);
});

// ——— The page in his app (web/shim.js) ———

const SHIM = await readFile(new URL('../desktop/src/web/shim.js', import.meta.url), 'utf8');
function appPage(hands) {
  const sockets = [];
  class FakeSocket {
    constructor() {
      this.sent = [];
      sockets.push(this);
    }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() {}
  }
  const context = {
    console: { ...console, warn: () => undefined }, Object, Array, Map, Set, Promise, JSON, Math, Number, String, Uint8Array, btoa, URL, Date,
    crypto: globalThis.crypto, setTimeout: (fn, ms, ...rest) => (fn.name === 'connect' ? undefined : setTimeout(fn, ms, ...rest)), clearTimeout,
    location: { protocol: 'https:', host: 'jester.example' },
    WebSocket: FakeSocket,
    Audio: class { addEventListener() {} },
    Event: class {},
    dispatchEvent() {},
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    screen: { width: 390, height: 844 },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone) Mobile/15E148 JesterPhone/1.7', maxTouchPoints: 5 },
    document: {
      visibilityState: 'visible',
      documentElement: { dataset: {}, classList: { add() {}, contains: () => false } },
      body: { append() {}, dataset: { state: 'idle' } },
      addEventListener() {},
      getElementById: () => null,
      createElement: (tag) => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); }, addEventListener() {} })
    },
    jesterPhone: { hands }
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(SHIM, context);
  sockets[0].onopen?.();
  const server = (message) => sockets.at(-1).onmessage({ data: JSON.stringify({ t: 'msg', message, sender: {} }) });
  const said = (type) => sockets.flatMap((one) => one.sent).filter((frame) => frame.t === 'msg' && frame.message?.type === type).map((frame) => frame.message);
  return { server, said };
}

test('the page tells whether the helper’s there, hands a task to the app, and sends its at-once answer back', async () => {
  const given = [];
  const page = appPage({ state: async () => ({ kinds: {}, seal: '', held: {}, uses: [], helper: { installed: true, paired: 'yes' } }), task: async (asked) => (given.push(asked), { ok: true, extra: 'not sent' }) });
  await flush();
  assert.deepEqual(page.said('jester/phone-hands')[0].helper, { installed: true, paired: false }, 'booleans only');
  page.server({ type: 'jester/phone-task', task: 'a'.repeat(32), caption: 'Reply to Sam' });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(given)), [{ task: 'a'.repeat(32), caption: 'Reply to Sam' }]);
  assert.deepEqual(page.said('jester/phone-tasked'), [{ type: 'jester/phone-tasked', task: 'a'.repeat(32), ok: true }]);
  const old = appPage({ state: async () => ({}) });
  await flush();
  assert.deepEqual(old.said('jester/phone-hands')[0].helper, { installed: false, paired: false });
  old.server({ type: 'jester/phone-task', task: 'b'.repeat(32), caption: 'x' });
  await flush();
  const no = old.said('jester/phone-tasked')[0];
  assert.equal(no.ok, false);
  assert.match(no.why, /can’t work other apps yet/);
  const broken = appPage({ state: async () => ({}), task: async () => { throw new Error('Not signed in.'); } });
  broken.server({ type: 'jester/phone-task', task: 'c'.repeat(32), caption: 'x' });
  await flush();
  assert.deepEqual(broken.said('jester/phone-tasked')[0], { type: 'jester/phone-tasked', task: 'c'.repeat(32), ok: false, why: 'Not signed in.' });
});

// ——— The loop (agent/phone-loop.js) ———

/**
 * A pretend phone, as the loop's session sees it: `screens` read in turn (the last one again after), `acts` answering
 * each act in turn (ok by default), and what was asked of it kept.
 */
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
    reads: [],
    acted: [],
    said: [],
    ended: null,
    async screen({ picture = false } = {}) {
      session.reads.push(picture);
      const next = screens.length > 1 ? screens.shift() : screens[0];
      return typeof next === 'function' ? next() : { ok: true, screen: next };
    },
    async act(actions, { approved = false } = {}) {
      session.acted.push({ actions, approved });
      const next = acts.shift();
      return typeof next === 'function' ? next(actions) : next || { ok: true, done: actions.length };
    },
    async say(text) {
      session.said.push(text);
      return { ok: true };
    },
    end(say = '') {
      session.ended = { say };
      session.overWhy = 'ended';
      controller.abort();
    },
    stop() {
      session.overWhy = 'stopped';
      controller.abort();
    },
    quiet() {
      session.overWhy = 'quiet';
      controller.abort();
    }
  };
  return session;
}

/** A model that answers each step from a list, and keeps what it was shown. */
function scripted(replies) {
  const seen = [];
  const model = async (request) => {
    seen.push(request);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return { json: typeof next === 'function' ? next(request) : next };
  };
  model.seen = seen;
  return model;
}

const notes = (elements, more = {}) => ({ app: 'com.apple.mobilenotes', name: 'Notes', width: 390, height: 844, keyboard: false, elements, ...more });
const messages = (elements, more = {}) => ({ app: 'com.apple.MobileSMS', name: 'Messages', width: 390, height: 844, keyboard: true, elements, ...more });
const el = (n, kind, label, more = {}) => ({ n, kind, label, x: 10, y: 40 * n, w: 300, h: 40, ...more });

test('a task of two steps: open the app, then tap and type in one go; it finishes, and the phone’s told its line', async () => {
  const home = { app: 'com.apple.springboard', name: 'Home Screen', width: 390, height: 844, keyboard: false, elements: [el(1, 'Icon', 'Notes')] };
  const opened = notes([el(1, 'Button', 'New Note'), el(2, 'TextView', 'Note', { input: true })]);
  const written = notes([el(1, 'Button', 'Done'), el(2, 'TextView', 'Note', { input: true, value: 'milk' })], { keyboard: true });
  const session = fakeSession({ screens: [home, opened, written] });
  const steps = [];
  const model = scripted([
    { task: 'Writing a note', actions: [{ do: 'open', app: 'Notes' }] },
    { actions: [{ do: 'tap', n: 2 }, { do: 'type', text: 'milk' }] },
    { finish: { success: true, say: 'I wrote “milk” in a new note.' } }
  ]);
  const confirm = async () => assert.fail('nothing here is asked about');
  const result = await runPhoneTask({ goal: 'write milk in a note on my phone', session, model, confirm, onStep: (step) => steps.push(step), verify: false });
  assert.equal(result.ok, true);
  assert.equal(result.say, 'I wrote “milk” in a new note.');
  assert.equal(result.actions, 3);
  assert.deepEqual(session.acted, [{ actions: [{ do: 'open', app: 'Notes' }], approved: false }, { actions: [{ do: 'tap', n: 2 }, { do: 'type', text: 'milk' }], approved: false }]);
  assert.deepEqual(session.ended, { say: 'I wrote “milk” in a new note.' });
  // The model saw numbered lines, with the field's kind; its caption was taken.
  assert.match(model.seen[1].prompt, /\[2\] TextView \\"Note\\" input/);
  assert.ok(steps.some((step) => step.phase === 'task' && step.caption === 'Writing a note'));
  // What's shown of a step never has what was typed in it.
  assert.ok(steps.filter((step) => step.label).every((step) => !/milk/.test(step.label)));
});

test('a vision model gets each screen’s picture, and may tap a place in it that has no number', async () => {
  const shot = notes([el(1, 'Button', 'New Note')], { jpeg: 'AAAA' });
  const session = fakeSession({ screens: [shot, notes([el(1, 'Button', 'Back')])] });
  const model = scripted([{ actions: [{ do: 'tap_at', x: 200.4, y: 300, what: 'the pencil icon' }] }, { finish: { success: true, say: 'Done.' } }]);
  const result = await runPhoneTask({ goal: 'tap the pencil', session, model, confirm: async () => false, see: true, verify: false });
  assert.equal(result.ok, true);
  assert.deepEqual(session.reads.slice(0, 2), [true, true], 'pictures asked for');
  assert.deepEqual(model.seen[0].images, [{ mimeType: 'image/jpeg', data: 'AAAA' }]);
  assert.deepEqual(session.acted[0].actions, [{ do: 'tap_at', x: 200, y: 300 }], 'its words for the place stay here');
});

test('a sensitive step is asked about first: a no ends the task with nothing done; a yes does it to a fresh read, approved', async () => {
  const thread = messages([el(1, 'TextField', 'iMessage', { input: true, value: 'On my way' }), el(2, 'Button', 'Send')]);
  const asked = [];
  const no = fakeSession({ screens: [thread] });
  const refused = await runPhoneTask({ goal: 'text Sam on my way', session: no, model: scripted([{ actions: [{ do: 'tap', n: 2 }] }]), confirm: async (ask) => (asked.push(ask), false), verify: false });
  assert.equal(refused.ok, false);
  assert.equal(refused.declined, true);
  assert.equal(refused.say, 'Okay, I didn’t do that.');
  assert.deepEqual(no.acted, [], 'nothing was tapped');
  assert.equal(asked[0].label, 'Tap “Send” in Messages on your iPhone?');
  assert.equal(asked[0].reason, 'it sends or posts something');

  // Yes: the screen read again (its numbers new), and Send tapped by its number there, with the user's OK.
  const fresh = messages([el(1, 'Button', 'Back'), el(2, 'TextField', 'iMessage', { input: true, value: 'On my way' }), el(3, 'Button', 'Send')]);
  // What was sent may not show: Send is still there after it.
  const yes = fakeSession({ screens: [thread, fresh, fresh] });
  let askingWhileAsked = null;
  const model = scripted([{ actions: [{ do: 'tap', n: 2 }] }, { actions: [{ do: 'tap', n: 3 }] }, { finish: { success: true, say: 'Sent.' } }, { finish: { success: true, say: 'Sent.' } }]);
  const done = await runPhoneTask({ goal: 'text Sam on my way', session: yes, model, confirm: async () => ((askingWhileAsked = yes.asking), true), verify: false });
  assert.equal(askingWhileAsked, true, 'the phone’s heard yes counts while it’s asked');
  assert.equal(yes.asking, false);
  assert.deepEqual(yes.acted[0], { actions: [{ do: 'tap', n: 3 }], approved: true });
  assert.equal(done.ok, true);
  // Asked for again, it isn't done twice.
  assert.equal(yes.acted.length, 1);
  assert.match(JSON.stringify(model.seen[2].prompt), /Already done once in this task/);
});

test('Return in a messaging app after typing is asked about with what it sends; the typing before it goes first', async () => {
  const thread = messages([el(1, 'TextField', 'iMessage', { input: true })]);
  const typed = messages([el(1, 'TextField', 'iMessage', { input: true, value: 'hi' })]);
  const session = fakeSession({ screens: [thread, typed, typed] });
  const asked = [];
  const result = await runPhoneTask({ goal: 'say hi to Sam', session, model: scripted([{ actions: [{ do: 'tap', n: 1 }, { do: 'type', text: 'hi' }, { do: 'enter' }] }]), confirm: async (ask) => (asked.push(ask.label), false), verify: false });
  assert.deepEqual(session.acted, [{ actions: [{ do: 'tap', n: 1 }, { do: 'type', text: 'hi' }], approved: false }]);
  assert.deepEqual(asked, ['Send “hi” in Messages on your iPhone?']);
  assert.equal(result.declined, true);
  assert.deepEqual(result.did, ['Tapped “iMessage” in Messages', 'Typed into “iMessage” in Messages'], 'what it did get done, never what was typed');
});

test('a secret is never typed, nor anything into a password field, nor a passcode on its keypad', async () => {
  const login = { app: 'com.bank.app', name: 'Bank', width: 390, height: 844, keyboard: true, elements: [el(1, 'TextField', 'Username', { input: true }), el(2, 'SecureTextField', 'Password', { input: true, secure: true })] };
  const session = fakeSession({ screens: [login] });
  const model = scripted([
    { actions: [{ do: 'tap', n: 2 }, { do: 'type', text: 'hunter2' }] },
    { actions: [{ do: 'type', text: '4111 1111 1111 1111' }] },
    { finish: { success: false, say: 'You’ll need to type your password.' } }
  ]);
  const result = await runPhoneTask({ goal: 'sign in to my bank', session, model, confirm: async () => true, verify: false });
  assert.deepEqual(session.acted, [], 'nothing of either was done');
  assert.equal(JSON.parse(model.seen[1].prompt).lastResult.detail, NEVER_TYPED);
  assert.equal(result.ok, false);
  assert.equal(result.say, 'You’ll need to type your password.');
  // The judge, on its own: a card's number, a code's field, a passcode's keys.
  const code = { ...login, elements: [el(1, 'TextField', 'Verification code', { input: true })] };
  assert.equal(judgePhone({ do: 'type', text: '123456' }, code, { field: code.elements[0] }).category, 'blocked');
  const zip = { ...login, elements: [el(1, 'TextField', 'ZIP code', { input: true })] };
  assert.equal(judgePhone({ do: 'type', text: '94110' }, zip, { field: zip.elements[0] }).category, 'browse');
  const lock = { app: 'com.apple.springboard', name: '', width: 390, height: 844, keyboard: false, elements: [el(1, 'StaticText', 'Enter Passcode'), el(2, 'Button', '1', { key: true })] };
  assert.equal(judgePhone({ do: 'tap', n: 2 }, lock, { target: lock.elements[1] }).category, 'blocked');
  // Unknown where it goes, with a password field there: never typed on a guess.
  assert.equal(judgePhone({ do: 'type', text: 'krish' }, login, {}).category, 'blocked');
});

test('Settings changes are asked about; a switch is asked as on or off; reading and moving about are not', () => {
  const settings = { app: 'com.apple.Preferences', name: 'Settings', width: 390, height: 844, keyboard: false, elements: [el(1, 'Switch', 'Low Power Mode', { toggle: true, on: false }), el(2, 'Cell', 'Battery Health & Charging'), el(3, 'Button', 'Turn Off Bluetooth')] };
  const flip = judgePhone({ do: 'tap', n: 1 }, settings, { target: settings.elements[0] });
  assert.equal(flip.category, 'sensitive');
  assert.equal(flip.question, 'Turn on “Low Power Mode” in Settings on your iPhone?');
  assert.equal(judgePhone({ do: 'tap', n: 2 }, settings, { target: settings.elements[1] }).category, 'browse');
  assert.equal(judgePhone({ do: 'tap', n: 3 }, settings, { target: settings.elements[2] }).category, 'sensitive');
  assert.equal(judgePhone({ do: 'swipe', dir: 'up' }, settings).category, 'browse');
  // A switch in another app is the app's own (the phone's RiskGate passes it too); "Delete" anywhere is asked about.
  const app = { ...settings, app: 'com.spotify.client', name: 'Spotify', elements: [el(1, 'Switch', 'Shuffle', { toggle: true, on: true }), el(2, 'Button', 'Delete playlist'), el(3, 'Button', 'deleteButton')] };
  assert.equal(judgePhone({ do: 'tap', n: 1 }, app, { target: app.elements[0] }).category, 'browse');
  assert.equal(judgePhone({ do: 'tap', n: 2 }, app, { target: app.elements[1] }).reason, 'it deletes something');
  // A message's text in a list is content, whatever it says.
  const chat = messages([el(1, 'Cell', 'Sam: can you send me the file when you get a chance')]);
  assert.equal(judgePhone({ do: 'tap', n: 1 }, chat, { target: chat.elements[0] }).category, 'browse');
  // "OK" under a question about deleting.
  const alert = notes([el(1, 'StaticText', 'Delete this note?'), el(2, 'Button', 'OK')]);
  assert.equal(judgePhone({ do: 'tap', n: 2 }, alert, { target: alert.elements[1] }).category, 'sensitive');
});

test('the helper in the way, a locked phone, a countdown cancelled on the phone, and a phone that went quiet each end the task plainly', async () => {
  const helper = await runPhoneTask({ goal: 'open WhatsApp', session: fakeSession({ screens: [() => ({ ok: false, helper: 'not-running', error: 'The helper isn’t running.' })] }), model: scripted([]), confirm: async () => true });
  assert.equal(helper.ok, false);
  assert.equal(helper.say, HELPER_WORDS['not-running']);
  assert.equal(helper.say, 'Open Jester on your phone so I can start its helper.');

  const locked = await runPhoneTask({ goal: 'open Notes', session: fakeSession({ screens: [SCREEN], acts: [{ ok: false, done: 0, locked: true }] }), model: scripted([{ actions: [{ do: 'open', app: 'Notes' }] }]), confirm: async () => true });
  assert.equal(locked.say, LOCKED_WORDS);

  const thread = messages([el(1, 'Button', 'Send')]);
  const cancelled = await runPhoneTask({ goal: 'send it', session: fakeSession({ screens: [thread], acts: [{ ok: false, done: 0, cancelled: true, risky: 'Tap Send' }] }), model: scripted([{ actions: [{ do: 'tap', n: 1 }] }]), confirm: async () => true });
  assert.equal(cancelled.say, 'Okay, I didn’t tap Send.');
  assert.equal(cancelled.declined, true);

  const session = fakeSession({ screens: [SCREEN] });
  const quiet = runPhoneTask({ goal: 'open Notes', session, model: async () => (session.quiet(), Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))), confirm: async () => true });
  assert.equal((await quiet).say, QUIET_SAY);
  assert.equal(session.ended, null, 'the phone’s side ended it: nothing more is sent');

  const stopped = fakeSession({ screens: [SCREEN] });
  const result = await runPhoneTask({ goal: 'open Notes', session: stopped, model: async () => (stopped.stop(), { json: { actions: [{ do: 'open', app: 'Notes' }] } }), confirm: async () => true });
  assert.equal(result.cancelled, true);
  assert.deepEqual(phoneOutcome(result), { outcome: null });
});

test('a finish is checked: sent back once after a step that changed nothing, then against a fresh screen', async () => {
  const same = notes([el(1, 'Button', 'Done')]);
  const verified = [];
  const model = scripted([
    { actions: [{ do: 'tap', n: 1 }] },
    { finish: { success: true, say: 'Saved.' } },
    { finish: { success: true, say: 'Saved.' } },
    { finish: { success: true, say: 'Saved.' } }
  ]);
  const result = await runPhoneTask({ goal: 'save the note', session: fakeSession({ screens: [same] }), model, confirm: async () => true, verify: async (ask) => (verified.push(ask), false) });
  assert.equal(JSON.parse(model.seen[1].prompt).lastResult.screenChanged, false);
  assert.equal(JSON.parse(model.seen[2].prompt).lastResult.detail, NOTHING_CHANGED_FINISH);
  assert.equal(verified.length, 1);
  assert.match(verified[0].screen, /\[1\] Button "Done"/);
  assert.equal(JSON.parse(model.seen[3].prompt).lastResult.detail, NOT_SHOWN_YET);
  assert.equal(result.ok, true);
  assert.equal(result.unconfirmed, true);
  assert.equal(result.say, `${UNSURE_DONE} Saved.`);
  // A check that says it shows ends it at once.
  const shown = await runPhoneTask({ goal: 'save the note', session: fakeSession({ screens: [same] }), model: scripted([{ actions: [{ do: 'tap', n: 1 }] }, { finish: { success: true, say: 'Saved.' } }, { finish: { success: true, say: 'Saved.' } }]), confirm: async () => true, verify: async () => true });
  assert.deepEqual([shown.ok, shown.say, shown.unconfirmed], [true, 'Saved.', undefined]);
});

test('a question only the user can settle is asked, kept, and never asked for a secret', async () => {
  const people = messages([el(1, 'Cell', 'Sam Lee'), el(2, 'Cell', 'Sam Ortiz')]);
  const chose = [];
  const asked = [];
  const model = scripted([{ ask: { question: 'Which Sam?', options: ['Sam Lee', 'Sam Ortiz'], about: 'which Sam' } }, { finish: { success: true, say: 'Opened Sam Ortiz.' } }]);
  const result = await runPhoneTask({ goal: 'open my chat with Sam', session: fakeSession({ screens: [people] }), model, confirm: async () => true, inquire: async (ask) => (asked.push(ask), 'Sam Ortiz'), onChose: (one) => chose.push(one), verify: false });
  assert.deepEqual(asked, [{ question: 'Which Sam?', options: ['Sam Lee', 'Sam Ortiz'], about: 'which Sam' }]);
  await flush();
  assert.deepEqual(chose, [{ about: 'which Sam', choice: 'Sam Ortiz' }]);
  assert.equal(JSON.parse(model.seen[1].prompt).lastResult.answer, 'Sam Ortiz');
  assert.deepEqual(result.chose, [{ about: 'which Sam', choice: 'Sam Ortiz' }]);
  // Asked for a password: refused, and asked again, the task ends there.
  const secret = await runPhoneTask({ goal: 'sign in', session: fakeSession({ screens: [people] }), model: scripted([{ ask: { question: 'What is your password?' } }, { ask: { question: 'What is your password?' } }]), confirm: async () => true, inquire: async () => assert.fail('never asked') });
  assert.equal(secret.ok, false);
  assert.match(secret.say, /passwords, codes and card numbers are yours/);
});

test('a reply is checked against the screen it was given: numbers that are there, a tap only first, open last', () => {
  const screen = screenOf({ app: 'x', name: 'X', width: 390, height: 844, keyboard: false, elements: [{ n: 1, kind: 'Button', label: 'A', x: 0, y: 0, w: 10, h: 10, on: 1 }, { n: 1, kind: 'Button', label: 'dupe', x: 0, y: 0, w: 1, h: 1 }, { n: 'x' }] });
  assert.equal(screen.elements.length, 1);
  assert.equal(screen.elements[0].on, true, 'the phone’s 0 or 1 read as off or on');
  assert.throws(() => validatePhoneTurn({ actions: [{ do: 'tap', n: 9 }] }, screen), /There is no \[9\]/);
  assert.throws(() => validatePhoneTurn({ actions: [{ do: 'swipe', dir: 'up' }, { do: 'tap', n: 1 }] }, screen), /A tap can only be the first/);
  assert.throws(() => validatePhoneTurn({ actions: [{ do: 'open', app: 'Notes' }, { do: 'type', text: 'x' }] }, screen), /open ends a reply/);
  assert.throws(() => validatePhoneTurn({ actions: [{ do: 'tap_at', x: 1, y: 1, what: 'x' }] }, screen), /Tap by number/);
  assert.throws(() => validatePhoneTurn({ actions: [{ do: 'type', text: 'a\nb' }] }, screen), /no line breaks/);
  assert.throws(() => validatePhoneTurn({ actions: [{ do: 'wait', s: 30 }] }, screen), /1 to 10/);
  assert.throws(() => validatePhoneTurn({ finish: { success: true, say: 'x' }, actions: [] }, screen), /exactly one/);
  assert.deepEqual(validatePhoneTurn({ actions: [{ do: 'tap', n: 1 }, { do: 'type', text: 'hi' }, { do: 'enter' }] }, screen).actions.length, 3);
  // The screen as the model reads it: a switch's state, a value only when it isn't the label, a secure field's never.
  const text = phoneScreenText(screenOf({ app: 'com.apple.Preferences', name: 'Settings', width: 390, height: 844, keyboard: true, elements: [{ n: 1, kind: 'Switch', label: 'Wi-Fi', toggle: true, on: 0, x: 0, y: 0, w: 1, h: 1 }, { n: 2, kind: 'SecureTextField', label: 'Password', secure: true, value: '••••', x: 0, y: 0, w: 1, h: 1 }] }));
  assert.match(text, /^App: Settings \(com\.apple\.Preferences\) · keyboard up/);
  assert.match(text, /\[1\] Switch "Wi-Fi" toggle off/);
  assert.match(text, /\[2\] SecureTextField "Password" secure$/m);
});

test('the loop and the line together: a pretend app polls, runs each command, and the task ends with its line', async () => {
  const tasks = createPhoneTasks();
  const session = tasks.open({ caption: 'Making a note' });
  const ran = [];
  const app = (async () => {
    let done;
    for (;;) {
      const got = await tasks.handle({ phone: 'p', task: session.id, ...(done ? { done } : {}) });
      done = undefined;
      if (got.gone || got.end) return got;
      if (got.wait) continue;
      ran.push(got.cmd.op);
      if (got.cmd.op === 'screen') done = { id: got.cmd.id, ok: true, screen: ran.length > 1 ? notes([el(1, 'TextView', 'Note', { input: true, value: 'milk' })]) : SCREEN };
      else done = { id: got.cmd.id, ok: true, done: got.cmd.actions?.length ?? 0 };
    }
  })();
  const result = await runPhoneTask({ goal: 'new note', session, model: scripted([{ actions: [{ do: 'tap', n: 1 }] }, { finish: { success: true, say: 'Made it.' } }]), confirm: async () => true, verify: false });
  assert.equal(result.ok, true);
  assert.deepEqual(await app, { ok: true, end: true, say: 'Made it.' });
  assert.deepEqual(ran, ['screen', 'act', 'screen']);
});

// ——— The brain's tool (work_phone) ———

test('work_phone is offered only with a phone whose helper is there, and only where a task can be begun', () => {
  const kit = createTools({ phoneWork: async () => ({ outcome: { ok: true, text: 'Done.' } }) });
  const names = (state) => kit.defs(state, { internal: true }).map((tool) => tool.name);
  assert.ok(!names({ computer: false }).includes('work_phone'));
  assert.ok(!names({ computer: false, phone: true }).includes('work_phone'), 'a phone page without the helper');
  assert.ok(names({ computer: false, phone: true, phoneApps: true }).includes('work_phone'));
  assert.ok(!createTools({}).defs({ phoneApps: true }, { internal: true }).some((tool) => tool.name === 'work_phone'), 'nowhere to begin one: not offered');
  const def = kit.defs({ phoneApps: true, phone: true }, { internal: true }).find((tool) => tool.name === 'work_phone');
  assert.deepEqual(def.input_schema.required, ['task']);
  assert.match(def.description, /use_phone is quicker and surer/);
  assert.match(def.description, /Not for the Mac’s own apps \(use_computer\)/);
  assert.match(def.description, /never types a password, a code or a card number/);
  assert.match(def.description, /can’t work a locked phone/);
  const others = kit.defs({ phoneApps: true, phone: true, computer: true }, { internal: true });
  assert.match(others.find((tool) => tool.name === 'use_phone').description, /is work_phone’s, when you have it/);
  assert.match(others.find((tool) => tool.name === 'use_computer').description, /that is work_phone, when you have it/);
});

test('work_phone hands over the task and the app, and words what came of it as use_computer’s', async () => {
  const given = [];
  const kept = [];
  const ways = { lines: () => ['Venmo account: personal'], set: async (about, choice) => (kept.push([about, choice]), { ok: true }) };
  let outcome = { outcome: { ok: true, text: 'Your balance is $42.', chose: [{ about: 'which Sam', choice: 'Sam Ortiz' }] } };
  const kit = createTools({ phoneWork: async (task, more) => (given.push([task, more]), outcome), ways });
  const done = await kit.call('work_phone', { task: 'check my balance', app: 'Venmo' }, { said: 'whats my venmo balance', typed: true });
  assert.equal(given[0][0], 'In Venmo: check my balance');
  assert.deepEqual(given[0][1], { said: 'whats my venmo balance', app: 'Venmo', ways: ['Venmo account: personal'], overheard: false, typed: true });
  assert.equal(done.ok, true);
  assert.match(done.text, /It worked\. Its report: “Your balance is \$42\.”/);
  assert.equal(done.report, 'Your balance is $42.');
  assert.deepEqual(kept, [['which Sam', 'Sam Ortiz']]);
  outcome = { outcome: { ok: false, text: 'Open Jester on your phone so I can start its helper.', did: ['Opened Venmo'] } };
  const part = await kit.call('work_phone', { task: 'pay Sam' }, {});
  assert.equal(part.ok, false);
  assert.match(part.text, /What it got done first: opened Venmo/);
  outcome = { outcome: null, did: ['Opened Venmo'] };
  const stopped = await kit.call('work_phone', { task: 'pay Sam' }, {});
  assert.equal(stopped.stopped, true);
  assert.match(stopped.text, /stopped before it finished/);
  outcome = { outcome: { ok: false, text: NO_PHONE_TASK } };
  assert.match((await kit.call('work_phone', { task: 'x' }, {})).text, /isn’t open, so I can’t work the phone from here/);
});

test('his abilities, his lead-in, and the phone’s card say it plainly', () => {
  assert.match(abilitiesPart({ phoneApps: true, tooled: true }), /Work any app on their iPhone by touch \(work_phone\)/);
  assert.doesNotMatch(abilitiesPart({ phoneApps: true }), /work_phone/, 'only to a model given his tools');
  assert.match(abilitiesPart({ phoneApps: false, tooled: true, phoneDo: ['flashlight'] }), /Jester’s helper isn’t set up on the phone yet/);
  assert.doesNotMatch(abilitiesPart({ tooled: true }), /helper/);
  assert.match(leadIn({ name: 'work_phone', input: { task: 'x' } }), /iPhone/);
  assert.equal(workLabel('work_phone', { task: 'reply to Sam on WhatsApp' }), 'Reply to Sam on WhatsApp');
  assert.equal(workLabel('work_phone', {}), 'Working on your iPhone');
  assert.equal(toolItem('work_phone', { task: 'pay Sam' }, { ok: false, did: ['Opened Venmo'] }).text, 'Stopped part way');
});

test('a phone task’s questions are asked in its chat, never on a Mac, quietly when the phone says them; Stop stops it', async () => {
  const asks = [];
  const remote = createRemoteHands({ onAsk: (label, chat, more) => asks.push([label, chat, more]), armMs: 0 });
  const hands = remote.for('chat-1', () => 'chat-1');
  const answer = hands.assistant.confirm('Tap “Send” in Messages on your iPhone?', { here: true, quiet: true });
  assert.deepEqual(asks, [['Tap “Send” in Messages on your iPhone?', 'chat-1', { quiet: true }]]);
  assert.equal(hands.assistant.asking, true);
  hands.assistant.answer(true);
  assert.equal(await answer, true);
  const which = hands.assistant.inquire({ question: 'Which Sam?', options: ['Sam Lee', 'Sam Ortiz'], here: true });
  assert.deepEqual(asks[1], ['Which Sam?', 'chat-1', { open: true, options: ['Sam Lee', 'Sam Ortiz'] }]);
  hands.assistant.answer('Sam Ortiz');
  assert.equal(await which, 'Sam Ortiz');
  let stopped = 0;
  const release = hands.assistant.phoneTask(() => (stopped += 1));
  assert.equal(hands.assistant.running, true);
  await hands.assistant.cancel();
  assert.equal(stopped, 1);
  assert.equal(hands.assistant.running, false);
  release();
  const again = hands.assistant.phoneTask(() => (stopped += 1));
  again();
  assert.equal(hands.assistant.running, false, 'over: no longer running');
});
