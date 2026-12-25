import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { driverPath, startDriver, toDipFrame, toOsFrame, toOsPoint } from '../desktop/src/main/driver.js';

test('the release driver is used while it is up to date, even with a newer debug build beside it', () => {
  const crate = fs.mkdtempSync(path.join(tmpdir(), 'jd-'));
  const exe = process.platform === 'win32' ? 'jester-driver.exe' : 'jester-driver';
  const at = (file, minutes) => {
    fs.mkdirSync(path.dirname(path.join(crate, file)), { recursive: true });
    fs.writeFileSync(path.join(crate, file), '');
    const time = new Date(Date.UTC(2026, 10, 7, 12, minutes));
    fs.utimesSync(path.join(crate, file), time, time);
  };
  const release = path.join(crate, 'target', 'release', exe);
  const debug = path.join(crate, 'target', 'debug', exe);
  at('Cargo.toml', 0);
  at('src/main.rs', 0);
  at(`target/debug/${exe}`, 30);
  assert.equal(driverPath({ crate }), debug);
  at(`target/release/${exe}`, 10);
  assert.equal(driverPath({ crate }), release);
  at('src/main.rs', 20);
  assert.equal(driverPath({ crate }), debug, 'the release build is out of date: the newer one');
  at(`target/release/${exe}`, 40);
  assert.equal(driverPath({ crate }), release);
  fs.rmSync(crate, { recursive: true, force: true });
});

let binary = null;
try {
  // JESTER_DRIVER_BINARY: another build than the one Jester runs (one under test, in a target folder of its own).
  binary = process.env.JESTER_DRIVER_BINARY || driverPath();
} catch {
  binary = null;
}
const skip = !binary && 'jester-driver is not built (npm run driver in desktop/)';

/** A dry run describes the events it would post and posts none. */
async function withDriver(run) {
  const driver = startDriver({ binary, dryRun: true });
  try {
    return await run(driver);
  } finally {
    driver.close();
  }
}

test('a dry run says so, and reports what the OS allows', { skip }, () =>
  withDriver(async (driver) => {
    const hello = await driver.call('hello');
    assert.equal(hello.dryRun, true);
    assert.equal(typeof hello.permissions.accessibility, 'boolean');
    assert.equal(typeof hello.permissions.postEvents, 'boolean');
  }));

test('a shortcut presses its modifiers first and lets go of them last', { skip }, () =>
  withDriver(async (driver) => {
    const { events } = await driver.call('key', { key: '4', modifiers: ['cmd', 'shift'] });
    assert.deepEqual(events.map((e) => `${e.event} ${e.key}`), ['keydown meta', 'keydown shift', 'keydown 4', 'keyup 4', 'keyup shift', 'keyup meta']);
    const held = await driver.call('key', { key: 'tab', modifiers: ['alt'], action: 'down' });
    assert.deepEqual(held.events.map((e) => `${e.event} ${e.key}`), ['keydown alt', 'keydown tab']);
    const released = await driver.call('key', { key: 'tab', modifiers: ['alt'], action: 'up' });
    assert.deepEqual(released.events.map((e) => `${e.event} ${e.key}`), ['keyup tab', 'keyup alt']);
  }));

test('a double-click moves there first and numbers its clicks', { skip }, () =>
  withDriver(async (driver) => {
    const { events } = await driver.call('click', { x: 120, y: 80, count: 2 });
    assert.deepEqual(events.map((e) => [e.event, e.count ?? null]), [['move', null], ['down', 1], ['up', 1], ['down', 2], ['up', 2]]);
    assert.ok(events.every((e) => e.x === 120 && e.y === 80));
  }));

test('moving with a button held is a drag', { skip }, () =>
  withDriver(async (driver) => {
    await driver.call('button', { x: 10, y: 10, down: true });
    assert.equal((await driver.call('move', { x: 50, y: 60 })).events[0].event, 'drag');
    await driver.call('button', { x: 50, y: 60, down: false });
    assert.equal((await driver.call('move', { x: 70, y: 60 })).events[0].event, 'move');
  }));

test('the second click of a pair can be pressed on its own, numbered as the second', { skip }, () =>
  withDriver(async (driver) => {
    const down = await driver.call('button', { x: 30, y: 40, down: true, count: 2 });
    const up = await driver.call('button', { x: 30, y: 40, down: false, count: 2 });
    assert.deepEqual([down.events[0].count, up.events[0].count], [2, 2]);
    assert.equal((await driver.call('button', { x: 30, y: 40, down: true })).events[0].count, 1, 'a plain press is a first click');
    await driver.call('button', { down: false });
  }));

test('a display left of the main one is at negative coordinates, and works', { skip }, () =>
  withDriver(async (driver) => {
    const { events } = await driver.call('move', { x: -1200, y: -40 });
    assert.deepEqual([events[0].x, events[0].y], [-1200, -40]);
  }));

test('carrying a window moves nothing real in a dry run', { skip }, () =>
  withDriver(async (driver) => {
    const found = await driver.call('windowAt', { x: 500, y: 300 });
    assert.deepEqual(found.events, [{ event: 'windowAt', x: 500, y: 300 }]);
    assert.equal(found.frame.w, 800);
    const { events } = await driver.call('moveWindow', { x: -40, y: 90 });
    assert.deepEqual(events, [{ event: 'moveWindow', x: -40, y: 90 }]);
  }));

test('text keeps every character, and line breaks are Enter', { skip }, () =>
  withDriver(async (driver) => {
    const { events } = await driver.call('text', { text: 'héllo\nworld 👋' });
    assert.deepEqual(events, [{ event: 'text', text: 'héllo' }, { event: 'keydown', key: 'enter' }, { event: 'keyup', key: 'enter' }, { event: 'text', text: 'world 👋' }]);
  }));

test('bad requests fail with a reason and leave the driver running', { skip }, () =>
  withDriver(async (driver) => {
    await assert.rejects(driver.call('key', { key: 'nope' }), /unknown key "nope"/);
    await assert.rejects(driver.call('key', { key: 'a', modifiers: ['hyper'] }), /unknown modifier "hyper"/);
    await assert.rejects(driver.call('teleport'), /bad request/);
    assert.equal((await driver.call('hello')).ok, true);
  }));

test('choosing a menu command, placing a window and acting are described in a dry run, not done', { skip }, () =>
  withDriver(async (driver) => {
    assert.deepEqual((await driver.call('menu', { pid: 1, path: ['File', 'New Note'], press: true, exact: true })).events, [{ event: 'menu', pid: 1, path: ['File', 'New Note'], exact: true }]);
    // `title`: which of the app's windows, by words from its title; none asked for, the one in front (2026-12-07).
    assert.deepEqual((await driver.call('placeWindow', { pid: 1, x: 0, y: 25, w: 756, h: 957, maximize: true })).events, [
      { event: 'placeWindow', pid: 1, frame: { x: 0, y: 25, w: 756, h: 957 }, maximize: true, fullscreen: false, title: null, raise: false }
    ]);
    assert.deepEqual((await driver.call('placeWindow', { pid: 1, x: 0, y: 25, w: 756, h: 957, title: 'Lecture notes' })).events, [
      { event: 'placeWindow', pid: 1, frame: { x: 0, y: 25, w: 756, h: 957 }, maximize: false, fullscreen: false, title: 'Lecture notes', raise: false }
    ]);
    // A window's own scrolling needs no element.
    assert.deepEqual((await driver.call('act', { snapshot: 3, action: 'scrollPage', value: 'down' })).events, [{ event: 'act', snapshot: 3, element: null, action: 'scrollPage', value: 'down' }]);
    await assert.rejects(driver.call('menu', { pid: 1, path: [] }), /1 to 6 titles/);
    await assert.rejects(driver.call('menu', { pid: 1, path: ['File', ' '] }), /1 to 6 titles/);
    await assert.rejects(driver.call('placeWindow', { pid: 1, x: 0, y: 0, w: 0, h: 500 }), /width and height/);
    assert.equal((await driver.call('hello')).ok, true);
  }));

test('a driver says what it can do, and does it', { skip }, (t) =>
  withDriver(async (driver) => {
    const { features, platform } = await driver.call('hello');
    if (!features) return t.skip('the built jester-driver is older than its features (npm run driver in desktop/)');
    if (platform !== 'macos') {
      // Refused, not passed over: a caller is never told an old answer is a new one.
      assert.deepEqual(features, []);
      await assert.rejects(driver.call('windows'), /Windows yet/);
      await assert.rejects(driver.call('snapshot', { landmarks: true }), /Windows yet/);
      return undefined;
    }
    assert.deepEqual(features, ['landmarks', 'windows', 'setNumber']);
    // A slider's number, given as one or as words, in a dry run described and not set.
    for (const value of [7, '10%']) assert.equal((await driver.call('act', { snapshot: 1, element: 2, action: 'setValue', value })).events[0].value, String(value));
    await assert.rejects(driver.call('act', { snapshot: 1, element: 2, action: 'setValue', value: [1] }), /bad request/);
    // This process has no windows; the screens are there all the same. Without Accessibility it says why it can't.
    const mine = await driver.call('windows', { pid: process.pid }).catch((err) => err.message);
    if (typeof mine === 'string') assert.match(mine, /Accessibility/);
    else {
      assert.deepEqual(mine.windows, []);
      assert.ok(Array.isArray(mine.screens));
      // An app that doesn't answer is named as one, so "no windows" is a fact.
      assert.deepEqual([mine.unanswered, mine.unasked, mine.partial], [[], [], false]);
    }
    return undefined;
  }));

test('Electron DIPs become physical pixels only on Windows', () => {
  const screen = {
    dipToScreenPoint: ({ x, y }) => ({ x: x * 1.5, y: y * 1.5 }),
    dipToScreenRect: (_window, { x, y, width, height }) => ({ x: x * 1.5, y: y * 1.5, width: width * 1.5, height: height * 1.5 }),
    screenToDipRect: (_window, { x, y, width, height }) => ({ x: x / 1.5, y: y / 1.5, width: width / 1.5, height: height / 1.5 })
  };
  assert.deepEqual(toOsPoint(screen, { x: 100, y: 40 }, 'win32'), { x: 150, y: 60 });
  assert.deepEqual(toOsPoint(screen, { x: 100, y: 40 }, 'darwin'), { x: 100, y: 40 });
  const frame = { x: 100, y: 40, w: 800, h: 600 };
  assert.deepEqual(toOsFrame(screen, frame, 'win32'), { x: 150, y: 60, w: 1200, h: 900 });
  assert.deepEqual(toDipFrame(screen, toOsFrame(screen, frame, 'win32'), 'win32'), frame);
  assert.deepEqual(toOsFrame(screen, frame, 'darwin'), frame);
});
