import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createEscStop, doublePress, EXPLAIN, RECHECK_MS, TWICE_MS } from '../desktop/src/main/esc-stop.js';
import { permissionItems, refusal } from '../desktop/src/main/permission-list.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** jester-driver --watch-keys, as far as esc-stop.js sees it: what it says is up to the test. */
function fakeWatchers() {
  const made = [];
  const spawn = (binary, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), binary, args, killed: null });
    child.say = (line) => child.stdout.write(`${JSON.stringify(line)}\n`);
    child.kill = (signal) => {
      child.killed = signal;
      setImmediate(() => child.emit('exit', null, signal));
    };
    child.die = (code = 1) => child.emit('exit', code, null);
    made.push(child);
    return child;
  };
  return { made, spawn };
}

function escStop({ allowed = true, askedBefore = false, enabled = () => true } = {}) {
  /** What macOS's own check says (listenAccess without a question): switched on in System Settings, or not. */
  let switchedOn = false;
  const { made, spawn } = fakeWatchers();
  const events = { stops: 0, explained: [], calls: [], changes: 0, marked: 0 };
  let clock = 10000;
  const timers = [];
  const stop = createEscStop({
    binary: '/bin/jester-driver',
    spawn,
    call: async (cmd, params) => (events.calls.push([cmd, params]), { granted: switchedOn }),
    onStop: async () => ((events.stops += 1), true),
    enabled,
    asked: async () => askedBefore || events.marked > 0,
    markAsked: async () => void (events.marked += 1),
    explain: (words) => events.explained.push(words),
    onChange: () => (events.changes += 1),
    now: () => clock,
    later: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    cancelLater: () => undefined
  });
  /** Each watcher started says it's watching, or that it can't. */
  const answer = async () => {
    await settle();
    for (const child of made.filter((one) => !one.answered)) {
      child.answered = true;
      child.say(allowed ? { event: 'ready' } : { event: 'unavailable', why: 'Input Monitoring is not allowed' });
      if (!allowed) setImmediate(() => child.emit('exit', 2, null));
    }
    await settle();
    await settle();
  };
  /** macOS's question, put (listenAccess with a prompt); the checks without one aren't questions. */
  const asks = () => events.calls.filter(([, params]) => params?.prompt);
  const switchOn = () => ((allowed = true), (switchedOn = true));
  return { stop, made, events, timers, answer, asks, switchOn, tick: (ms) => (clock += ms), allow: (on) => (allowed = on) };
}

test('two presses within a second are a stop; a third starts a new pair', () => {
  const press = doublePress();
  assert.equal(press(0), false);
  assert.equal(press(TWICE_MS + 1), false, 'too far apart');
  assert.equal(press(TWICE_MS + 500), true, 'within a second of the one before');
  assert.equal(press(TWICE_MS + 600), false, 'the pair is used up');
  assert.equal(press(TWICE_MS + 700), true);
});

test('Esc twice stops the running task, from the driver’s own watcher of plain Esc presses', async () => {
  const { stop, made, events, answer, tick } = escStop();
  const started = stop.start();
  await answer();
  assert.equal(await started, true);
  assert.deepEqual(made[0].args, ['--watch-keys']);
  assert.equal(made[0].binary, '/bin/jester-driver');
  assert.equal(stop.status(), 'granted');
  assert.equal(events.changes, 1, 'the permission list is read again');
  made[0].say({ event: 'escape' });
  await settle();
  tick(1500);
  made[0].say({ event: 'escape' });
  await settle();
  assert.equal(events.stops, 0, 'a second and a half apart is two single presses');
  tick(400);
  made[0].say({ event: 'escape' });
  await settle();
  assert.equal(events.stops, 1);
  assert.deepEqual(events.calls, [], 'allowed already: macOS is never asked');
});

test('turned off in Settings, the presses count for nothing and the watcher goes', async () => {
  let on = true;
  const { stop, made, events, answer } = escStop({ enabled: () => on });
  void stop.start();
  await answer();
  on = false;
  made[0].say({ event: 'escape' });
  made[0].say({ event: 'escape' });
  await settle();
  assert.equal(events.stops, 0);
  await stop.sync();
  assert.equal(made[0].killed, 'SIGTERM');
  assert.equal(stop.watching, false);
  await settle();
  assert.equal(made.length, 1, 'stopped on purpose, it isn’t started again');
});

test('not allowed: nothing watches, nothing breaks, and macOS is asked once, after the first task, with why first', async () => {
  const { stop, made, events, answer, timers, allow, asks } = escStop({ allowed: false });
  void stop.start();
  await answer();
  assert.equal(stop.status(), 'not-determined');
  assert.equal(stop.watching, false);
  assert.equal(events.calls.length, 0, 'not at startup');

  await stop.busy(true);
  assert.equal(asks().length, 0, 'not in the middle of the task, over the app it works in');
  await stop.busy(false);
  await answer();
  assert.deepEqual(events.explained, [EXPLAIN], 'the plain words come first');
  assert.match(EXPLAIN.detail, /only watches for the Esc key/);
  assert.deepEqual(asks(), [['listenAccess', { prompt: true }]]);
  assert.equal(events.marked, 1, 'kept: never asked again by a task');
  assert.equal(stop.status(), 'not-determined', 'macOS has asked, and the user hasn’t answered yet: not refused');

  // Switched on in System Settings a moment later: the next try watches.
  allow(true);
  const tried = timers.at(-1);
  assert.equal(tried.ms, 3000);
  const watching = tried.fn();
  await answer();
  await watching;
  assert.equal(stop.status(), 'granted');
  assert.equal(made.at(-1).killed, null);

  // Another task: no second question.
  await stop.busy(true);
  await stop.busy(false);
  assert.equal(asks().length, 1);
});

test('asked before and refused: a task doesn’t ask again; turning it on does', async () => {
  const { stop, answer, asks } = escStop({ allowed: false, askedBefore: true });
  void stop.start();
  await answer();
  assert.equal(stop.status(), 'denied');
  await stop.busy(true);
  await stop.busy(false);
  assert.equal(asks().length, 0);
  void stop.sync({ turnedOn: true });
  await answer();
  await answer();
  assert.deepEqual(asks(), [['listenAccess', { prompt: true }]]);
});

test('no answer in the two minutes after macOS asks: refused, and switched on in System Settings later, it watches', async () => {
  const { stop, made, events, timers, answer, tick, switchOn, asks } = escStop({ allowed: false });
  void stop.start();
  await answer();
  await stop.busy(true);
  await stop.busy(false);
  await answer();
  assert.equal(stop.status(), 'not-determined');
  // The retries run out with no answer that allowed it.
  for (let at = 0; at <= 125000; at += 3000) {
    tick(3000);
    const next = timers.at(-1);
    if (next.done) break;
    next.done = true;
    const tried = next.fn();
    await answer();
    await tried;
  }
  assert.equal(stop.status(), 'denied');
  const spawned = made.length;

  // Long after: switched on in System Settings › Input Monitoring. The next task begun finds it, with no question.
  switchOn();
  const begun = stop.busy(true);
  await answer();
  await begun;
  assert.equal(stop.status(), 'granted');
  assert.equal(stop.watching, true);
  assert.equal(made.length, spawned + 1);
  assert.equal(asks().length, 1, 'macOS isn’t asked again');
  assert.ok(events.changes > 0);
});

test('refused, it’s looked at again when the permissions are read, at most every few seconds and with no question', async () => {
  const { stop, events, answer, tick, switchOn, asks } = escStop({ allowed: false, askedBefore: true });
  void stop.start();
  await answer();
  assert.equal(stop.status(), 'denied');
  const checks = () => events.calls.filter(([cmd, params]) => cmd === 'listenAccess' && !params?.prompt).length;
  stop.recheck();
  await settle();
  assert.equal(checks(), 1);
  stop.recheck();
  await settle();
  assert.equal(checks(), 1, 'not again within RECHECK_MS');
  switchOn();
  tick(RECHECK_MS);
  stop.recheck();
  await answer();
  await answer();
  assert.equal(checks(), 2);
  assert.equal(stop.status(), 'granted', 'Settings › Permissions shows it allowed without a relaunch');
  assert.equal(stop.watching, true);
  assert.equal(asks().length, 0);
});

test('a watcher that dies is started again, a few times at most', async () => {
  const { stop, made, timers, answer, tick } = escStop();
  void stop.start();
  await answer();
  made[0].die();
  assert.equal(timers.length, 1);
  timers[0].fn();
  await answer();
  assert.equal(made.length, 2);
  assert.equal(stop.status(), 'granted');
  // Dying as soon as it starts, over and over: five tries in all, then left.
  for (let i = 0; i < 6; i++) {
    made.at(-1).die();
    if (timers.length > made.length - 1) timers.at(-1).fn();
    await answer();
  }
  assert.equal(made.length, 6, 'the first, and five more');
  // One that kept watching a good while before it died is started again as new.
  tick(61000);
  made.at(-1).die();
  assert.equal(timers.length, 6, 'five restarts used up, and none for a quick death');
  const steady = escStop();
  void steady.stop.start();
  await steady.answer();
  for (let i = 0; i < 7; i++) {
    steady.tick(61000);
    steady.made.at(-1).die();
    steady.timers.at(-1).fn();
    await steady.answer();
  }
  assert.equal(steady.made.length, 8, 'each had watched for a minute: each is started again');
});

test('Input Monitoring is in the permission list once known, asked for with Allow…, and said plainly when missing', () => {
  const items = permissionItems('darwin', { inputMonitoring: 'not-determined' });
  const item = items.find((one) => one.id === 'inputMonitoring');
  assert.equal(item.label, 'Input Monitoring');
  assert.equal(item.tier, 'optional');
  assert.equal(item.action, 'request');
  assert.match(item.why, /Esc twice|Esc key/);
  assert.equal(item.where, 'System Settings › Privacy & Security › Input Monitoring');
  assert.equal(permissionItems('darwin', { inputMonitoring: 'denied' }).find((one) => one.id === 'inputMonitoring').action, 'open-settings');
  assert.equal(permissionItems('darwin', {}).some((one) => one.id === 'inputMonitoring'), false, 'not listed until it’s known');
  assert.equal(permissionItems('win32', { inputMonitoring: 'granted' }).some((one) => one.id === 'inputMonitoring'), false, 'Windows asks nothing for it');
  assert.match(refusal('inputMonitoring', { platform: 'darwin' }).say, /stop a task/);
});

// The real jester-driver, when it's built: its new commands, and its watcher (which only listens).
let binary = null;
try {
  binary = (await import('../desktop/src/main/driver.js')).driverPath();
} catch {
  binary = null;
}
const skip = !binary && 'jester-driver is not built (npm run driver in desktop/)';

test('the driver says whether Secure Input is on and whether it may watch keys', { skip }, async () => {
  const { startDriver } = await import('../desktop/src/main/driver.js');
  const driver = startDriver({ binary, dryRun: true });
  try {
    assert.equal(typeof (await driver.call('secureInput')).secureInput, 'boolean');
    assert.equal(typeof (await driver.call('listenAccess')).granted, 'boolean', 'asked without a prompt, it only reads');
    if (process.platform === 'darwin') assert.equal(typeof (await driver.call('hello')).permissions.listenEvents, 'boolean');
  } finally {
    driver.close();
  }
});

test('the real watcher says it’s watching or that it can’t, and ends when Jester does', { skip }, async () => {
  const { spawn } = await import('node:child_process');
  const child = spawn(binary, ['--watch-keys'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const first = await new Promise((resolve) => child.stdout.once('data', (data) => resolve(JSON.parse(String(data).split('\n')[0]))));
  assert.ok(['ready', 'unavailable'].includes(first.event), JSON.stringify(first));
  const ended = new Promise((resolve) => child.once('exit', resolve));
  child.stdin.end();
  assert.equal(typeof (await ended), 'number', 'its stdin closed, it ends by itself');
});
