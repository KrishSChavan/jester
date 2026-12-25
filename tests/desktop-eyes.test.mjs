// His live eyes (the user's choice, 2026-12-24: watching only during tasks): native/jester-eyes watched over by
// eyes.js. What's checked: that it says when the screen has settled and what changed, that every way of not seeing
// answers null and never "nothing changed", that a picture never goes without its black boxes, and that a no (the
// switch, macOS, the menu bar's Stop) is kept to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import { createEyes, eyesPath } from '../desktop/src/main/eyes.js';
import { createDesktopHost } from '../desktop/src/main/agent/host.js';
import { swiftArgs } from '../desktop/scripts/build-eyes.mjs';

/** A stand-in for native/jester-eyes: `sent` is what it was told, `answers` what it says to each op (null: nothing);
    `stuck`: it's told things, and says nothing at all. */
function fakeHelper(answers = {}) {
  const helper = { sent: [], spawned: 0, killed: 0 };
  helper.ops = (op) => helper.sent.filter((command) => command.op === op);
  helper.spawn = () => {
    helper.stuck = false;
    helper.spawned += 1;
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => (helper.killed += 1);
    helper.child = child;
    helper.say = (object) => child.stdout.write(`${JSON.stringify(object)}\n`);
    let buffered = '';
    child.stdin.on('data', (chunk) => {
      buffered += chunk;
      let at;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const command = JSON.parse(buffered.slice(0, at));
        buffered = buffered.slice(at + 1);
        helper.sent.push(command);
        const answer = command.op in answers ? answers[command.op] : { ok: true };
        const said = typeof answer === 'function' ? answer(command) : answer;
        if (said && command.id && !helper.stuck) helper.say({ id: command.id, ...said });
      }
    });
    child.stdin.on('finish', () => setImmediate(() => child.emit('exit', 0, null)));
    return child;
  };
  helper.changed = (rects, more = {}) => helper.say({ event: 'changed', rects, share: 0.1, at: Date.now(), ...more });
  return helper;
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const WINDOW = { x: 0, y: 40, w: 800, h: 600 };
/** Until it has been asked, after a quiet time, whether it's there, and has said so: `sure` waits on that. */
const PROVEN = 420;
const BUTTON = { x: 100, y: 100, w: 80, h: 24 };
const eyesOn = (helper, options = {}) => createEyes({ binary: '/fake/jester-eyes', spawnImpl: helper.spawn, ...options });

test('a task opens them once, on the display it’s on, with Jester’s own windows left out; its end closes them', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper, { pids: () => [7, 8] });
  assert.equal(helper.spawned, 0, 'nothing runs until a task wants it');
  assert.equal(eyes.state, 'idle');
  const [first, same] = await Promise.all([eyes.start({ rect: WINDOW }), eyes.start({ rect: WINDOW })]);
  assert.deepEqual([first, same], [true, true]);
  assert.equal(await eyes.start({ rect: { x: 0, y: 40, width: 800, height: 600 } }), true, 'Electron’s way of writing the same place');
  assert.equal(helper.ops('start').length, 1);
  assert.deepEqual(helper.ops('start')[0].rect, WINDOW);
  assert.deepEqual(helper.ops('start')[0].exclude, [process.pid, 7, 8]);
  assert.equal(eyes.watching, true);
  // Another window, behind the user's: watched by its number.
  assert.equal(await eyes.start({ window: 42 }), true);
  assert.equal(helper.ops('start')[1].window, 42);
  eyes.stop();
  await tick();
  assert.equal(helper.ops('stop').length, 1);
  assert.equal(eyes.state, 'idle');
  assert.equal(helper.child.stdin.writableEnded, false, 'kept a while, idle: its first look is the slow one');
  assert.equal(await eyes.start({ rect: WINDOW }), true);
  assert.equal(helper.spawned, 1);
  eyes.quit();
  assert.equal(helper.child.stdin.writableEnded, true, 'quitting ends it');
});

test('settled: once a change has come and gone, with how long it took', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  const waiting = eyes.settled({ quietMs: 220, within: 3000 });
  await tick(60);
  helper.changed([BUTTON]);
  await tick(120);
  helper.changed([BUTTON]);
  const got = await waiting;
  assert.equal(got.settled, true);
  assert.equal(got.changed, true);
  const took = Date.now() - from;
  assert.ok(took >= 180 + 220 - 20 && took < 1500, `counted from the last change (${took} ms)`);
  eyes.quit();
});

test('settled: nothing changing is an answer too, after as long as it was given to begin', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  assert.deepEqual({ ...(await eyes.settled({ quietMs: 50, nothing: 350 })), ms: 0 }, { settled: true, changed: false, ms: 0 });
  assert.ok(Date.now() - from >= 330);
  // Shorter than a frame takes to come: not said so soon, for a change could still be on its way.
  const soon = Date.now();
  await eyes.settled({ quietMs: 1 });
  assert.ok(Date.now() - soon >= 170);
  eyes.quit();
});

test('settled: never past its time, and let go by the task’s own signal', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const busy = setInterval(() => helper.changed([BUTTON]), 40);
  const late = await eyes.settled({ quietMs: 200, within: 400 });
  assert.equal(late.settled, false);
  assert.equal(late.changed, true);
  const abort = new AbortController();
  const stopped = eyes.settled({ quietMs: 200, within: 5000, signal: abort.signal });
  setTimeout(() => abort.abort(), 30);
  assert.equal((await stopped).settled, false);
  clearInterval(busy);
  eyes.quit();
});

test('what changed since a step, and where; a video that stopped is dated to when it did', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  assert.equal(eyes.changedSince(Date.now()), null, 'not watching: it can’t say');
  const before = Date.now() - 1000;
  await eyes.start({ rect: WINDOW });
  await tick();
  assert.equal(eyes.changedSince(before), null, 'before they opened: it can’t say');
  const from = Date.now();
  assert.deepEqual(eyes.changedSince(from), { changed: false, rects: [], share: 0, at: 0, sure: false }, 'too soon to be sure');
  helper.changed([BUTTON, { x: 500, y: 500, w: 40, h: 40 }], { share: 0.25 });
  await tick();
  const all = eyes.changedSince(from);
  assert.equal(all.changed, true);
  assert.equal(all.rects.length, 2);
  assert.equal(all.share, 0.25);
  assert.deepEqual(eyes.changedSince(from, { rect: { x: 90, y: 90, w: 20, h: 20 } }).rects, [BUTTON]);
  assert.equal(eyes.changedSince(from, { rect: { x: 700, y: 60, w: 20, h: 20 } }).changed, false);
  await tick(5);
  const later = Date.now();
  helper.changed([BUTTON], { at: from });
  await tick(200);
  assert.deepEqual([eyes.changedSince(later).changed, eyes.changedSince(later).sure], [false, false], 'not till it has said, after that, that it’s there');
  // Which it's asked for, for the next time.
  await tick(PROVEN - 200);
  assert.deepEqual([eyes.changedSince(later).changed, eyes.changedSince(later).sure], [false, true]);
  eyes.quit();
});

test('what changed only where something keeps moving is never “nothing changed”: it can’t be told', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  const waiting = eyes.settled({ since: from, quietMs: 100, nothing: 300 });
  // His seventh scroll, on a pane the helper takes for a film by now.
  await tick(40);
  helper.say({ event: 'moved', rects: [WINDOW], at: Date.now() });
  assert.equal(await waiting, null);
  const seen = eyes.changedSince(from);
  assert.deepEqual([seen.changed, seen.sure], [false, false]);
  assert.deepEqual(seen.rects, [WINDOW], 'and where it can’t be told is said');
  // Somewhere the film isn't, it's known.
  assert.equal(eyes.changedSince(from, { rect: { x: 2000, y: 40, w: 100, h: 100 } }).sure, true);
  // And something else changing beside it is a change all the same, not held up by the film.
  const again = Date.now();
  const film = setInterval(() => helper.say({ event: 'moved', rects: [{ x: 500, y: 300, w: 200, h: 120 }], at: Date.now() }), 60);
  helper.changed([BUTTON]);
  const got = await eyes.settled({ since: again, quietMs: 100, within: 3000 });
  clearInterval(film);
  assert.deepEqual([got?.settled, got?.changed], [true, true]);
  eyes.quit();
});

test('a page still drawing itself, taken for a film meanwhile, isn’t “settled”', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  helper.changed([WINDOW]);
  const drawing = setInterval(() => helper.say({ event: 'moved', rects: [WINDOW], at: Date.now() }), 60);
  assert.equal(await eyes.settled({ since: from, quietMs: 100, within: 3000 }), null);
  clearInterval(drawing);
  // Once it has stopped, it has settled.
  await tick(400);
  const done = await eyes.settled({ since: from, quietMs: 100, within: 3000 });
  assert.deepEqual([done.settled, done.changed], [true, true]);
  eyes.quit();
});

test('settled: quiet for as long as was asked, though each change is heard of late', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  const drawn = [];
  // Drawn every 180 ms, and known here 150 ms after it was, as a frame and the way here take.
  const drawing = setInterval(() => {
    const at = Date.now();
    drawn.push(at);
    setTimeout(() => helper.changed([BUTTON], { at }), 150);
    if (drawn.length === 6) clearInterval(drawing);
  }, 180);
  const got = await eyes.settled({ since: from, quietMs: 250, nothing: 500, within: 5000 });
  assert.equal(got.settled, true);
  assert.equal(drawn.length, 6, 'not said while it was still being drawn');
  assert.ok(Date.now() - drawn.at(-1) >= 250);
  eyes.quit();
});

test('his steps are told to the helper, once each, so that what they change isn’t taken for a film', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  eyes.acted();
  await eyes.start({ rect: WINDOW });
  await tick();
  const step = Date.now();
  eyes.acted(step);
  await eyes.settled({ since: step, quietMs: 1 });
  await tick(5);
  assert.deepEqual(helper.ops('acted').map((command) => command.at), [step], 'not again by the wait that follows it');
  const next = Date.now();
  await eyes.settled({ since: next, quietMs: 1 });
  assert.deepEqual(helper.ops('acted').map((command) => command.at), [step, next], 'by the wait, when nobody else said');
  eyes.quit();
});

test('one window watched by itself: a menu of its is another window, so nothing changing is never sure', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ window: 42 });
  await tick();
  const from = Date.now();
  assert.equal(await eyes.settled({ since: from, quietMs: 50, nothing: 200 }), null);
  assert.deepEqual([eyes.changedSince(from).changed, eyes.changedSince(from).sure], [false, false]);
  const step = Date.now();
  helper.changed([BUTTON]);
  const got = await eyes.settled({ since: step, quietMs: 50 });
  assert.deepEqual([got.settled, got.changed], [true, true]);
  assert.equal(eyes.changedSince(step).sure, true);
  eyes.quit();
});

test('what’s been let go of can’t be answered for', async () => {
  const helper = fakeHelper();
  let ahead = 0;
  const eyes = eyesOn(helper, { now: () => Date.now() + ahead });
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  helper.changed([BUTTON]);
  await tick();
  assert.equal(eyes.changedSince(from).changed, true);
  ahead = 70_000;
  helper.changed([BUTTON], { at: Date.now() + ahead, rects: [{ x: 0, y: 0, w: 5, h: 5 }] });
  const place = { rect: BUTTON };
  await tick();
  eyes.changedSince(from + 1000, place);
  await tick(PROVEN);
  assert.equal(eyes.changedSince(from, place).sure, false, 'a minute on, that change is no longer kept');
  assert.equal(eyes.changedSince(Date.now() + ahead - 5000, place).sure, true);
  eyes.quit();
});

test('looking away ends with the task, though nobody said resume', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  eyes.pause();
  eyes.stop();
  assert.equal(await eyes.start({ rect: WINDOW }), true);
  await tick();
  assert.equal(eyes.watching, true);
  assert.deepEqual(helper.sent.map((command) => command.op), ['start', 'pause', 'stop', 'resume', 'start']);
  eyes.quit();
});

test('a window that has moved on the display that’s watched is no new start; on another display it is', async () => {
  const helper = fakeHelper({ start: (command) => ({ ok: true, rect: command.rect?.x >= 1500 ? { x: 1500, y: 0, w: 1500, h: 900 } : { x: 0, y: 0, w: 1500, h: 900 } }) });
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  helper.changed([BUTTON]);
  await tick();
  assert.equal(await eyes.start({ rect: { ...WINDOW, x: 1 } }), true);
  assert.equal(helper.ops('start').length, 1);
  assert.equal(eyes.changedSince(from).changed, true, 'and what was seen is still known');
  assert.equal(await eyes.start({ rect: { ...WINDOW, x: 1600 } }), true);
  assert.equal(helper.ops('start').length, 2);
  assert.equal(eyes.changedSince(from), null);
  eyes.quit();
});

test('looks and words that come late: null, and the watching goes on', async () => {
  const helper = fakeHelper({ looks: null });
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  assert.deepEqual(await Promise.all([1, 2, 3, 4].map((id) => eyes.looks([{ id, rect: WINDOW }]))), [null, null, null, null]);
  // It says it's there, so it isn't ended, and what it sees is believed.
  const from = Date.now();
  await tick(1200);
  assert.equal(helper.killed, 0);
  assert.equal(eyes.watching, true);
  assert.equal((await eyes.settled({ since: from })).changed, false);
  assert.equal(eyes.changedSince(from).sure, true);
  eyes.quit();
});

test('stuck in the middle of a task: never “nothing changed”, and it’s ended by the second step and opened again', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  helper.stuck = true;
  for (let step = 0; step < 2; step += 1) {
    const from = Date.now();
    eyes.acted(from);
    assert.equal(await eyes.settled({ since: from, quietMs: 50, nothing: 200 }), null, 'nothing heard from it isn’t a still screen');
    const seen = eyes.changedSince(from);
    assert.notEqual(seen?.sure, true);
  }
  assert.equal(helper.killed, 1);
  await tick(400);
  assert.equal(helper.spawned, 2);
  assert.equal(eyes.watching, true);
  const from = Date.now();
  assert.equal((await eyes.settled({ since: from, quietMs: 50, nothing: 200 })).changed, false, 'one that answers is believed again');
  assert.equal(eyes.changedSince(from).sure, true);
  eyes.quit();
});

test('stuck after a change was seen: that it changed is known, that it has settled isn’t; an answer, late as it is, ends the doubt', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  helper.stuck = true;
  const from = Date.now();
  helper.changed([BUTTON]);
  assert.equal(await eyes.settled({ since: from, quietMs: 50 }), null);
  assert.deepEqual([eyes.changedSince(from).changed, eyes.changedSince(from).sure], [true, true]);
  await tick(1000);
  const later = Date.now();
  await tick(200);
  assert.equal(eyes.changedSince(later).sure, false, 'its time to answer is up, and still nothing');
  helper.stuck = false;
  helper.say({ id: helper.ops('acted')[0].id, ok: true });
  await tick();
  assert.equal((await eyes.settled({ since: later })).changed, false);
  assert.equal(eyes.changedSince(later).sure, true);
  assert.equal(helper.killed, 0);
  eyes.quit();
});

test('a helper that’s behind: “nothing changed” waits for its word, given after the quiet, that everything before has been told', async () => {
  // All it says comes 350 ms late, in order, as it does when it has too much to do. It had answered the step's own
  // question in time, and told of the change after "nothing" had been said, at every step (2026-12-24).
  const step = async (late) => {
    const helper = fakeHelper({ acted: null, status: null });
    const eyes = eyesOn(helper);
    await eyes.start({ rect: WINDOW });
    await tick();
    const { say } = helper;
    const slowly = (object) => setTimeout(() => say(object), late);
    const answered = new Set();
    const answering = setInterval(() => {
      for (const { op, id } of helper.sent) if (/acted|status/.test(op) && !answered.has(id)) slowly({ id: (answered.add(id), id), ok: true });
    }, 2);
    const from = Date.now();
    eyes.acted(from);
    setTimeout(() => slowly({ event: 'changed', rects: [BUTTON], share: 0.1, at: Date.now() }), 150);
    // As the host asks it (host.js watch).
    const got = await eyes.settled({ since: from, quietMs: 140, nothing: 420, within: 920 });
    const seen = eyes.changedSince(from);
    clearInterval(answering);
    eyes.quit();
    return [got?.changed ?? null, seen.changed, seen.sure];
  };
  const [late, tooLate] = await Promise.all([step(350), step(850)]);
  assert.deepEqual(late, [true, true, true]);
  assert.deepEqual(tooLate, [null, false, false], 'waited for no longer than its limit: then it can’t be said');
});

test('one that freezes in the middle of a step: that step isn’t “nothing changed” either', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  eyes.acted(from);
  await tick(40);
  helper.stuck = true;
  assert.equal(await eyes.settled({ since: from, quietMs: 140, nothing: 420, within: 920 }), null);
  assert.ok(Date.now() - from < 1000, 'within its time');
  assert.deepEqual([eyes.changedSince(from).changed, eyes.changedSince(from).sure], [false, false]);
  eyes.quit();
});

test('one that’s well is asked once a wait, and that costs next to nothing', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  for (let step = 1; step <= 3; step += 1) {
    const from = Date.now();
    const got = await eyes.settled({ since: from, quietMs: 50, nothing: 200 });
    assert.deepEqual([got.settled, got.changed], [true, false]);
    assert.ok(got.ms < 260, `${got.ms} ms`);
    assert.equal(helper.ops('status').length, step);
  }
  eyes.quit();
});

test('a step’s change where something moves by itself comes out of the host as one to look at, not as nothing', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  const pane = { x: 100, y: 200, w: 300, h: 300 };
  const screen = { snapshot: 1, app: { name: 'Mine', pid: 7 }, window: { id: 5, title: 'Board', frame: { x: 0, y: 0, w: 640, h: 560 } }, elements: [{ id: 0, role: 'button', label: 'Next', frame: { x: 500, y: 100, w: 80, h: 30 } }] };
  let moves = [];
  const driver = {
    call: async (command) => {
      if (command === 'snapshot') return screen;
      if (command === 'frontmost') return { app: screen.app };
      if (moves.length) helper.say({ event: 'moved', rects: moves, at: Date.now() });
      return {};
    }
  };
  const host = createDesktopHost({ driver, activate: async () => undefined, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), platform: 'darwin', eyes, displayOf: () => 3 });
  host.begin();
  await eyes.start({ display: 3 });
  const press = () => host.execute({ action: 'click', id: 0 }, screen, { verify: true });
  assert.equal((await press()).changed, false, 'where nothing moved, nothing did');
  moves = [pane];
  const result = await press();
  assert.equal(result.unseen, true, result.changes);
  assert.notEqual(result.changed, false);
  eyes.quit();
});

test('looks that never come from one that says nothing at all: it’s asked whether it’s there, and ended after three', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  helper.stuck = true;
  await Promise.all([1, 2, 3].map((id) => eyes.looks([{ id, rect: WINDOW }])));
  const from = Date.now();
  await tick(200);
  assert.equal(helper.ops('status').length, 3);
  assert.equal(eyes.changedSince(from).sure, false);
  await tick(1000);
  assert.equal(helper.killed, 1);
  eyes.quit();
});

test('every way of not seeing answers null, at once, and asks for nothing', async () => {
  const missing = createEyes({ binary: null, spawnImpl: () => assert.fail('nothing to start') });
  const helper = fakeHelper();
  const refused = eyesOn(helper, { allowed: () => false });
  const off = eyesOn(helper);
  off.setEnabled(false);
  for (const [eyes, state] of [[missing, 'missing'], [refused, 'not-allowed'], [off, 'off']]) {
    assert.equal(await eyes.start({ rect: WINDOW }), false);
    assert.equal(eyes.state, state);
    assert.equal(await eyes.settled(), null);
    assert.equal(eyes.changedSince(Date.now()), null);
    assert.equal(await eyes.crop({ rect: BUTTON, mask: [] }), null);
    assert.equal(await eyes.looks([{ id: 1, rect: BUTTON }]), null);
    assert.equal(await eyes.read({ rect: BUTTON, mask: [] }), null);
    eyes.stop();
    eyes.quit();
  }
  assert.equal(helper.spawned, 0);
  // Jester thinks he may, and macOS says otherwise: as if he mayn't, and not tried over and over.
  const denied = fakeHelper({ start: { ok: false, need: 'permission' } });
  const eyes = eyesOn(denied);
  assert.equal(await eyes.start({ rect: WINDOW }), false);
  assert.equal(eyes.watching, false);
  await tick(20);
  assert.equal(denied.ops('start').length, 1);
  eyes.quit();
});

test('a password being typed: looked away from, whoever’s waiting let go, and what happened meanwhile isn’t claimed', async () => {
  const helper = fakeHelper({ crop: { ok: true, jpeg: 'abcd', width: 10, height: 10, rect: BUTTON, masked: 0 } });
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const from = Date.now();
  const waiting = eyes.settled({ within: 3000 });
  helper.say({ event: 'sight', on: false, why: 'secure' });
  assert.equal(await waiting, null);
  assert.equal(eyes.state, 'away');
  assert.equal(await eyes.crop({ rect: BUTTON, mask: [] }), null);
  assert.equal(helper.ops('crop').length, 0, 'not even asked');
  await tick(5);
  helper.say({ event: 'sight', on: true });
  await tick();
  assert.equal(eyes.watching, true);
  assert.equal(eyes.changedSince(from), null, 'a time it wasn’t looking');
  assert.equal(eyes.changedSince(Date.now()).changed, false);
  // Told to by Jester, before he hands a field to the user.
  eyes.pause();
  eyes.pause();
  await tick();
  assert.equal(helper.ops('pause').length, 1);
  assert.equal(await eyes.settled(), null);
  eyes.resume();
  await tick();
  assert.equal(helper.ops('resume').length, 1);
  assert.equal(eyes.watching, false, 'not until its first frame');
  helper.say({ event: 'sight', on: true });
  await tick();
  assert.equal(eyes.watching, true);
  eyes.quit();
});

test('a password begun while a picture was on its way: the picture is dropped', async () => {
  const helper = fakeHelper({ crop: null });
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const picture = eyes.crop({ rect: BUTTON, mask: [] });
  await tick();
  helper.say({ event: 'sight', on: false, why: 'secure' });
  helper.say({ id: helper.ops('crop')[0].id, ok: true, jpeg: 'abcd', width: 10, height: 10, rect: BUTTON, masked: 0 });
  assert.equal(await picture, null);
  eyes.quit();
});

test('a picture never goes without its black boxes: not given, or not a place, and there’s none', async () => {
  const helper = fakeHelper({ crop: { ok: true, jpeg: 'abcd', width: 10, height: 10, rect: BUTTON, masked: 1 }, read: { ok: true, lines: [{ text: 'Hi', rect: BUTTON, confidence: 1 }], removed: 2 } });
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  for (const mask of [undefined, null, [{ x: 1, y: 2, w: 3 }], [null], [BUTTON, { x: NaN, y: 0, w: 1, h: 1 }]]) {
    assert.equal(await eyes.crop({ rect: BUTTON, mask }), null);
    assert.equal(await eyes.read({ rect: BUTTON, mask }), null);
  }
  assert.equal(helper.ops('crop').length + helper.ops('read').length, 0);
  assert.deepEqual(await eyes.crop({ rect: WINDOW, mask: [BUTTON], maxWidth: 640 }), { jpeg: 'abcd', width: 10, height: 10, rect: BUTTON, masked: 1 });
  assert.deepEqual(helper.ops('crop')[0].mask, [BUTTON]);
  assert.equal(helper.ops('crop')[0].maxWidth, 640);
  assert.deepEqual(await eyes.read({ rect: WINDOW, mask: [] }), { lines: [{ text: 'Hi', rect: BUTTON, confidence: 1 }], removed: 2 });
  eyes.quit();
});

test('how controls look, by their ids; ones with no place aren’t asked about', async () => {
  const look = { id: 3, colour: '#000000', background: '#ffffff', contrast: 21, textHeight: 12, dimmed: false };
  const helper = fakeHelper({ looks: { ok: true, looks: [look] } });
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  assert.deepEqual(await eyes.looks([{ id: 3, rect: BUTTON }, { id: 4 }]), [look]);
  assert.deepEqual(helper.ops('looks')[0].boxes, [{ id: 3, rect: BUTTON }]);
  assert.deepEqual(await eyes.looks([]), []);
  eyes.quit();
});

test('a start that fails for a moment is tried again; a window that isn’t there isn’t', async () => {
  let starts = 0;
  const helper = fakeHelper({ start: () => ((starts += 1) === 1 ? { ok: false, detail: 'Failed during stream due to application connection being interrupted' } : { ok: true }) });
  const eyes = eyesOn(helper);
  assert.equal(await eyes.start({ rect: WINDOW }), false, 'whoever asked isn’t kept waiting');
  await tick(400);
  assert.equal(eyes.watching, true);
  eyes.quit();
  const gone = fakeHelper({ start: { ok: false, detail: 'no such window' } });
  const none = eyesOn(gone);
  assert.equal(await none.start({ window: 99 }), false);
  await tick(400);
  assert.equal(gone.ops('start').length, 1);
  assert.equal(none.state, 'idle');
  none.quit();
});

test('windows that close while they’re watched, one after another, never use up its chances', async () => {
  let closed = false;
  const helper = fakeHelper({ start: () => (closed ? ((closed = false), { ok: false, detail: 'no such window' }) : { ok: true }) });
  const eyes = eyesOn(helper);
  for (let window = 1; window <= 6; window += 1) {
    assert.equal(await eyes.start({ window }), true, `window ${window}`);
    await tick();
    closed = true;
    helper.child.emit('exit', 0, null);
    await tick(350);
  }
  eyes.quit();
});

test('its helper dying mid-task: whoever waits is let go, and it’s opened again; not over and over', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const waiting = eyes.settled({ within: 5000 });
  helper.child.emit('exit', null, 'SIGKILL');
  assert.equal(await waiting, null);
  assert.equal(eyes.watching, false);
  await tick(400);
  assert.equal(eyes.watching, true, 'the task gets it back');
  for (let i = 0; i < 3; i += 1) {
    helper.child.emit('exit', 1, null);
    await tick(350);
  }
  assert.equal(helper.spawned, 4);
  assert.equal(eyes.watching, false, 'left closed for the rest of this task');
  // The task's own looks ask for it again and again, and each had begun the count anew.
  for (const where of [{ rect: WINDOW }, { window: 42 }, { rect: WINDOW }]) assert.equal(await eyes.start(where), false);
  await tick(400);
  assert.equal(helper.spawned, 4);
  // The next task is another matter.
  eyes.stop();
  assert.equal(await eyes.start({ rect: WINDOW }), true);
  eyes.quit();
});

test('a helper that answers nothing: null within its time, and it’s ended after three', async () => {
  const helper = fakeHelper({ crop: null });
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => eyes.crop({ rect: BUTTON, mask: [] }))), [null, null, null]);
  assert.equal(helper.killed, 1);
  assert.equal(eyes.watching, false);
  eyes.quit();
});

test('stopped by the user from the menu bar: a no, kept to until it’s switched on again', async () => {
  const helper = fakeHelper();
  const states = [];
  const eyes = eyesOn(helper, { onChange: (state) => states.push(state) });
  await eyes.start({ rect: WINDOW });
  await tick();
  helper.say({ event: 'stopped', why: 'you' });
  await tick(400);
  assert.equal(helper.ops('start').length, 1, 'not opened again');
  eyes.stop();
  assert.equal(await eyes.start({ rect: WINDOW }), false);
  assert.equal(eyes.state, 'stopped-by-you');
  eyes.setEnabled(false);
  eyes.setEnabled(true);
  assert.equal(await eyes.start({ rect: WINDOW }), true);
  assert.deepEqual([...new Set(states)].sort(), ['idle', 'off', 'starting', 'stopped-by-you', 'watching'].sort());
  eyes.quit();
});

test('switched off mid-task: the stream and its helper end now', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  await eyes.start({ rect: WINDOW });
  await tick();
  const waiting = eyes.settled({ within: 5000 });
  eyes.setEnabled(false);
  assert.equal(await waiting, null);
  await tick(20);
  assert.equal(helper.child.stdin.writableEnded, true);
  assert.equal(eyes.state, 'off');
  eyes.quit();
});

test('stopped while it was still opening: it doesn’t end up watching', async () => {
  const helper = fakeHelper({ start: null });
  const eyes = eyesOn(helper);
  const opening = eyes.start({ rect: WINDOW });
  await tick();
  eyes.stop();
  helper.say({ id: helper.ops('start')[0].id, ok: true });
  assert.equal(await opening, false);
  assert.equal(eyes.watching, false);
  assert.equal(helper.ops('stop').length, 1);
  eyes.quit();
});

test('events reach who asked for them, until they stop listening', async () => {
  const helper = fakeHelper();
  const eyes = eyesOn(helper);
  const heard = [];
  const off = eyes.on('still', (event) => heard.push(event.for));
  await eyes.start({ rect: WINDOW });
  await tick();
  helper.say({ event: 'still', for: 250, at: Date.now(), movers: [] });
  await tick();
  off();
  helper.say({ event: 'still', for: 900, at: Date.now(), movers: [] });
  await tick();
  assert.deepEqual(heard, [250]);
  eyes.quit();
});

test('built as his other helpers are: for a macOS, never found elsewhere', () => {
  assert.deepEqual(swiftArgs('in.swift', 'out', 'arm64'), ['swiftc', '-swift-version', '5', '-O', '-target', 'arm64-apple-macos14.0', '-o', 'out', 'in.swift']);
  assert.equal(eyesPath({ platform: 'win32' }), null);
  assert.equal(eyesPath({ platform: 'linux', resourcesPath: '/' }), null);
  assert.equal(eyesPath({ platform: 'darwin', resourcesPath: '/nowhere' }), null);
});

// What needs no screen and no permission in the helper itself: what's a change, what keeps moving, the black boxes, and
// what's taken out of words read. Only where it's been built (npm run eyes).
const built = eyesPath();
test('the helper’s own test passes', { skip: built ? false : 'native/jester-eyes isn’t built here' }, () => {
  const said = execFileSync(built, ['--self-test'], { encoding: 'utf8', timeout: 20000 });
  assert.match(said, /all passed/);
  assert.doesNotMatch(said, /not ok/);
});

test('the helper writes nothing to disk: no file is opened, and pictures are made in memory', () => {
  const source = fs.readFileSync(new URL('../desktop/native/jester-eyes/eyes.swift', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /CGImageDestinationCreateWithURL|write\(to|FileManager|FileHandle|fopen|URLSession|CGRequestScreenCaptureAccess/);
});
