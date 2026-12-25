// The border round the Mac's screen while he has the pointer and keys (the user, 2026-12-24): when it's up, when it's
// fainter, and that it always goes. The drawing itself is native/jester-glow's own --self-test, and README check 293.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { actingDriver, createActingLock } from '../desktop/src/main/acting-lock.js';
import { AT_WORK, createGlow, glowPath, IDLE_MS, LINGER_MS, QUICK_MS, SHOWN_MIN_MS, WAITING } from '../desktop/src/main/glow.js';
import { HELPERS } from '../desktop/src/main/self-update.js';
import { swiftArgs } from '../desktop/scripts/build-glow.mjs';

const settled = () => new Promise((resolve) => setImmediate(resolve));

/** A glow on a clock of the test's own, and a stand-in for its helper: `sent` is what it was told, by helper. */
function glowing({ binary = '/fake/jester-glow', failing = false } = {}) {
  let clock = 1000;
  let timers = [];
  const helpers = [];
  const lines = [];
  const glow = createGlow({
    binary,
    log: (...parts) => lines.push(parts.join(' ')),
    now: () => clock,
    later: (fn, ms) => {
      const timer = { fn, at: clock + ms };
      timers.push(timer);
      return timer;
    },
    never: (timer) => (timers = timers.filter((one) => one !== timer)),
    spawnImpl: () => {
      if (failing) throw new Error('not allowed');
      const child = Object.assign(new EventEmitter(), {
        sent: [],
        ended: false,
        stdin: Object.assign(new EventEmitter(), {
          writable: true,
          write: (line) => child.sent.push(JSON.parse(line)),
          end: () => {
            child.ended = true;
            child.stdin.writable = false;
          }
        }),
        stderr: new EventEmitter()
      });
      helpers.push(child);
      return child;
    }
  });
  const wait = (ms) => {
    const until = clock + ms;
    for (;;) {
      const next = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((one) => one !== next);
      clock = Math.max(clock, next.at);
      next.fn();
    }
    clock = until;
  };
  const task = { who: 'your task', hands: true, stopped: false };
  return { glow, wait, helpers, lines, task, told: () => helpers.flatMap((helper) => helper.sent.map(({ op, level }) => (op === 'show' ? level : op))) };
}

test('a task: up at once as he takes over, out as he’s done, both as a fade', () => {
  const g = glowing();
  assert.equal(g.helpers.length, 0, 'nothing runs till it’s needed');
  g.glow.turn(g.task);
  assert.deepEqual(g.told(), [AT_WORK]);
  assert.ok(g.helpers[0].sent[0].fadeMs >= 200);
  g.wait(20_000);
  g.glow.turn(null);
  assert.deepEqual(g.told(), [AT_WORK], 'not in the gap between two turns');
  g.wait(LINGER_MS);
  assert.deepEqual(g.told(), [AT_WORK, 'hide']);
  assert.ok(g.helpers[0].sent[1].fadeMs >= 200);
  assert.equal(g.glow.level, 0);
});

test('one turn straight after another is one border, not two', () => {
  const g = glowing();
  g.glow.turn(g.task);
  g.wait(5000);
  g.glow.turn(null);
  g.wait(LINGER_MS - 50);
  g.glow.turn({ ...g.task, who: 'Hermes' });
  g.wait(5000);
  assert.deepEqual(g.told(), [AT_WORK]);
});

test('stopped by them: out at once, with no wait for his task to unwind', () => {
  const g = glowing();
  g.glow.turn(g.task);
  g.wait(400);
  g.glow.turn({ ...g.task, stopped: true });
  assert.deepEqual(g.told(), [AT_WORK, 'hide']);
  g.glow.turn(null);
  g.wait(5000);
  assert.deepEqual(g.told(), [AT_WORK, 'hide']);
});

test('a question of his: fainter till it’s answered, and up again as he goes on', () => {
  const g = glowing();
  g.glow.turn(g.task);
  g.glow.asking(true);
  g.wait(30_000);
  g.glow.asking(false);
  assert.deepEqual(g.told(), [AT_WORK, WAITING, AT_WORK]);
  // Asked with nothing in hand (an email to send): no border at all.
  const idle = glowing();
  idle.glow.asking(true);
  idle.glow.asking(false);
  assert.deepEqual(idle.told(), []);
});

test('a spoken command’s one click is over before a border; two windows being arranged aren’t, and aren’t a flash', () => {
  const g = glowing();
  const spoken = { ...g.task, who: 'a spoken command' };
  g.glow.turn(spoken);
  g.wait(QUICK_MS - 50);
  g.glow.turn(null);
  g.wait(5000);
  assert.deepEqual(g.told(), []);
  g.glow.turn(spoken);
  g.wait(QUICK_MS + 100);
  assert.deepEqual(g.told(), [AT_WORK]);
  g.glow.turn(null);
  g.wait(LINGER_MS + 50);
  assert.deepEqual(g.told(), [AT_WORK], 'still coming up: it isn’t snatched away');
  g.wait(SHOWN_MIN_MS);
  assert.deepEqual(g.told(), [AT_WORK, 'hide']);
});

test('showing how, he touches nothing: no border', () => {
  const g = glowing();
  g.glow.turn({ ...g.task, hands: false });
  g.wait(5000);
  assert.equal(g.helpers.length, 0);
});

test('its helper is let go of when idle, started again when needed, and put back when it dies at work', () => {
  const g = glowing();
  g.glow.turn(g.task);
  g.glow.turn(null);
  g.wait(SHOWN_MIN_MS + IDLE_MS + 10);
  assert.equal(g.helpers[0].ended, true);
  g.helpers[0].emit('exit', 0, null);
  assert.deepEqual(g.lines, [], 'ending when told to is nothing to say');
  g.glow.turn(g.task);
  assert.equal(g.helpers.length, 2);
  g.helpers[1].emit('exit', null, 'SIGKILL');
  assert.equal(g.helpers.length, 3);
  assert.deepEqual(g.helpers[2].sent.map(({ op }) => op), ['show']);
  // One that keeps dying isn't started for ever, and the next thing he does tries it afresh.
  for (let i = 0; i < 10; i += 1) g.helpers.at(-1).emit('exit', 1, null);
  const most = g.helpers.length;
  assert.ok(most <= 5, `${most} started`);
  g.glow.turn(null);
  g.glow.turn(g.task);
  assert.equal(g.helpers.length, most + 1);
});

test('no helper, or one that can’t be started: said once a turn, and nothing else changes', () => {
  const none = glowing({ binary: () => null });
  for (let i = 0; i < 3; i += 1) {
    none.glow.turn(none.task);
    none.glow.asking(true);
    none.glow.asking(false);
    none.glow.turn(null);
  }
  assert.equal(none.lines.length, 1);
  assert.match(none.lines[0], /npm run glow/);
  const refused = glowing({ failing: true });
  refused.glow.turn(refused.task);
  refused.glow.asking(true);
  assert.equal(refused.lines.length, 1);
});

test('quitting: its line is closed, so it fades and ends, and nothing starts it again', () => {
  const g = glowing();
  g.glow.turn(g.task);
  g.glow.stop();
  assert.equal(g.helpers[0].ended, true);
  g.glow.turn(g.task);
  g.wait(10_000);
  assert.equal(g.helpers.length, 1);
});

test('the turn says who has it: as it’s taken, passed on, stopped and given up, once each', async () => {
  const seen = [];
  const lock = createActingLock({ stoppedGraceMs: 20 });
  lock.configure({ change: (now) => seen.push(now && `${now.who}${now.stopped ? ', stopped' : ''}${now.hands ? '' : ', only showing'}`) });
  let end;
  const first = lock.run('your task', () => new Promise((resolve) => (end = resolve)));
  const second = lock.run('Hermes', async () => undefined);
  await settled();
  end();
  await Promise.all([first, second]);
  assert.deepEqual(seen.splice(0), ['your task', 'Hermes', null], 'never nobody in between');
  await lock.run('your task', async () => undefined, { hands: false });
  assert.deepEqual(seen.splice(0), ['your task, only showing', null]);
  // Stopped: said then, not when it gets round to letting go; and one that never does is let go of all the same.
  const controller = new AbortController();
  void lock.run('your task', () => new Promise(() => undefined), { signal: controller.signal });
  await settled();
  controller.abort();
  assert.deepEqual(seen.splice(0), ['your task', 'your task, stopped']);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(seen.splice(0), [null]);
  // A spoken command: from its first click, not before; and Stop.
  let clicked;
  const spoken = lock.scope('a spoken command', async () => {
    assert.deepEqual(seen, []);
    await lock.act('a spoken command', async () => undefined);
    await new Promise((resolve) => (clicked = resolve));
  });
  await settled();
  await settled();
  assert.deepEqual(seen.splice(0), ['a spoken command']);
  lock.stopCommands();
  assert.deepEqual(seen.splice(0), ['a spoken command, stopped', null]);
  clicked();
  await spoken;
  // Begun by another app or Hermes, who may only want something looked up: no hands till something of it works the Mac,
  // and Stop, which stops the task within their turn, is said as it's pressed.
  const stop = new AbortController();
  let unwound;
  await lock.run('Hermes', async () => {
    assert.deepEqual(seen.splice(0), ['Hermes, only showing']);
    const task = lock.run('your task', () => new Promise((resolve) => (unwound = resolve)), { signal: stop.signal });
    assert.deepEqual(seen.splice(0), ['Hermes']);
    stop.abort();
    assert.deepEqual(seen.splice(0), ['Hermes, stopped']);
    unwound();
    await task;
  }, { outside: true, hands: false });
  assert.deepEqual(seen.splice(0), [null]);
  await lock.run('Hermes', () => lock.act('a spoken command', async () => undefined), { outside: true, hands: false });
  assert.deepEqual(seen.splice(0), ['Hermes, only showing', 'Hermes', null]);
  // What shows it breaking is never the turn's trouble.
  lock.configure({ change: () => { throw new Error('no screen'); } });
  assert.equal(await lock.run('your task', async () => 'done'), 'done');
  assert.deepEqual(lock.state, { holder: '', waiting: 0 });
});

test('a spoken command bringing an app to the front is shown from then, and nothing waits for it', async () => {
  const seen = [];
  const lock = createActingLock({ change: (now) => seen.push(now && `${now.who}${now.stopped ? ', stopped' : ''}${now.hands ? '' : ', only showing'}`) });
  const done = [];
  const driver = actingDriver({ call: async (op) => (done.push(op), {}) }, { lock });
  const opening = () => {
    let there;
    const command = lock.scope('a spoken command', async () => {
      driver.begins();
      driver.begins();
      await new Promise((resolve) => (there = resolve));
      return 'over';
    });
    return { there: () => there(), command };
  };
  // An app that takes its time to open, and the next thing said meanwhile: done at once (it waited 8 s for Xcode).
  const slow = opening();
  await settled();
  assert.deepEqual(seen.splice(0), ['a spoken command'], 'before anything is pressed');
  assert.deepEqual(lock.state, { holder: '', waiting: 0 });
  await lock.scope('a spoken command', () => driver.call('key', { key: 'return' }));
  assert.deepEqual(done.splice(0), ['key'], 'Return too: it never waited');
  assert.equal(seen.at(-1), 'a spoken command', 'the first is still at it');
  seen.length = 0;
  slow.there();
  assert.equal(await slow.command, 'over');
  assert.deepEqual(seen.splice(0), [null]);
  // Stop: said as it's pressed.
  const stopped = opening();
  await settled();
  lock.stopCommands();
  assert.deepEqual(seen.splice(0), ['a spoken command', 'a spoken command, stopped', null]);
  stopped.there();
  await stopped.command;
  assert.equal(seen.splice(0).filter(Boolean).length, 0);
  // From there to its last press, once each; and what only reads after it (the web) isn't him at the computer.
  await lock.scope('a spoken command', async () => {
    driver.begins();
    await driver.call('minimizeWindows', {});
    assert.deepEqual([...new Set(seen.splice(0))], ['a spoken command']);
    driver.rests();
    assert.deepEqual(seen.splice(0), ['a spoken command, only showing']);
    driver.rests();
    assert.deepEqual([seen.length, lock.state.holder], [0, 'a spoken command'], 'the turn’s still its own: another app’s task waits');
    await driver.call('click', {});
    assert.deepEqual(seen.splice(0), ['a spoken command'], 'till it acts again');
    driver.rests();
    driver.begins();
    assert.deepEqual(seen.splice(0), ['a spoken command, only showing', 'a spoken command']);
  });
  assert.deepEqual(seen.splice(0), [null]);
  // One that has only been opening something so far.
  await lock.scope('a spoken command', async () => (driver.begins(), driver.rests(), driver.rests()));
  assert.deepEqual(seen.splice(0), ['a spoken command', null]);
  // Within a turn it's the holder's to say: "show me how" brings an app forward to point in, and it's still theirs.
  await lock.run('your task', async () => (driver.begins(), driver.rests()), { hands: false });
  assert.deepEqual(seen.splice(0), ['your task, only showing', null]);
});

test('a command said over a task at work ends the task, and goes on itself', async () => {
  const lock = createActingLock();
  const done = [];
  const driver = actingDriver({ call: async (op) => (done.push(op), {}) }, { lock });
  // An older one still waiting is ended by it too.
  let end;
  const task = lock.run('your task', () => new Promise((resolve) => (end = resolve)));
  await settled();
  const older = lock.scope('a spoken command', () => driver.call('click', {}));
  await settled();
  const newer = lock.scope('a spoken command', async () => {
    lock.stopCommands({ butMine: true });
    end();
    await driver.call('scroll', {});
  });
  await assert.rejects(older, { name: 'AbortError' });
  await Promise.all([task, newer]);
  assert.deepEqual(done, ['scroll']);
  // Stop itself, said or pressed, is for everything.
  await assert.rejects(lock.scope('a spoken command', async () => (lock.stopCommands(), driver.call('scroll', {}))), { name: 'AbortError' });
});

test('the helper: a Mac’s only, built for both processors, kept up to date, and in no picture of the screen', () => {
  assert.equal(glowPath({ platform: 'win32' }), null);
  assert.equal(glowPath({ platform: 'linux', resourcesPath: '/' }), null);
  assert.equal(glowPath({ platform: 'darwin', resourcesPath: '/nowhere' }), null);
  assert.ok(swiftArgs('a', 'b', 'x86_64').includes('x86_64-apple-macos12.0'));
  assert.ok(HELPERS.some((helper) => helper.name === 'glow'));
  const source = fs.readFileSync(new URL('../desktop/native/jester-glow/glow.swift', import.meta.url), 'utf8');
  // His own eyes would take its fade for something a click did (eyes.js), and his model would ask about it.
  assert.match(source, /sharingType = \.none/);
  assert.match(source, /ignoresMouseEvents = true/);
  // And his hands never take its window for a menu that opened.
  const driver = fs.readFileSync(new URL('../desktop/native/jester-driver/src/mac.rs', import.meta.url), 'utf8');
  assert.match(driver, /JESTER_GLOW: &str = "jester-glow"/);
});

const built = glowPath();
test('the helper’s own test passes', { skip: built ? false : 'native/jester-glow isn’t built here' }, () => {
  const done = spawnSync(built, ['--self-test'], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(done.status, 0, done.stdout + done.stderr);
});
