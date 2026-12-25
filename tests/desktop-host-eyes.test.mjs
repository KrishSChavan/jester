/**
 * The host with the screen watched for it (eyes.js), and with a driver that gives landmarks, windows and amounts,
 * 2026-12-24: what's seen saves reads and waits, what can't be seen changes nothing, and a slider is set, never typed at.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, stillMeant } from '../desktop/src/main/agent/actions.js';
import { createDesktopHost } from '../desktop/src/main/agent/host.js';
import { landmarkText } from '../desktop/src/main/agent/landmarks.js';
import { screenChanges, screenShape } from '../desktop/src/main/agent/screen.js';
import { effectOf } from '../desktop/src/main/agent/loop.js';

const ALL = ['landmarks', 'windows', 'setNumber'];
const box = (x, y, w = 80, h = 30) => ({ x, y, w, h });
const screen = (elements, more = {}) => ({ snapshot: 1, app: { name: 'Music', pid: 7 }, window: { id: 55, title: 'Player', frame: box(0, 0, 1000, 800) }, elements, ...more });
const PLAYER = screen([{ id: 0, role: 'button', label: 'Shuffle', frame: box(100, 100) }, { id: 1, role: 'slider', label: 'Volume', value: '40', frame: box(300, 700, 200, 20) }]);

function setUp({ answers = {}, eyes = null, features = ALL, ...more } = {}) {
  const calls = [];
  let at = 1000;
  const driver = {
    call: async (cmd, params) => {
      calls.push([cmd, params]);
      const answer = answers[cmd];
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'function') return answer(params);
      return answer ?? (cmd === 'snapshot' ? PLAYER : cmd === 'frontmost' ? { app: { name: 'Music', pid: 7 } } : {});
    }
  };
  const host = createDesktopHost({
    driver, activate: async () => undefined, openApp: async () => ({ ok: true, text: '' }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }),
    wait: async (ms) => { at += ms; }, now: () => at, platform: 'darwin', features: () => features, eyes, displayOf: () => 3, ...more
  });
  host.begin();
  return { host, calls, of: (cmd) => calls.filter(([name]) => name === cmd).map(([, params]) => params) };
}
/** Eyes that say what they're told to. */
function fakeEyes({ settled = null, since = null, looks = null, watching = true } = {}) {
  const seen = { started: [], stopped: 0, asked: [] };
  return {
    seen,
    get watching() { return watching; },
    start: async (where) => void seen.started.push(where),
    stop: () => { seen.stopped += 1; },
    settled: async (how) => (seen.asked.push(how), typeof settled === 'function' ? settled(how) : settled),
    changedSince: (...args) => (typeof since === 'function' ? since(...args) : since),
    looks: async (boxes) => (seen.boxes = boxes, looks)
  };
}

test('the screen is watched from a task’s first read, on the display it’s on, and never after it', async () => {
  const eyes = fakeEyes();
  const { host, of } = setUp({ eyes });
  await host.observe();
  assert.deepEqual(eyes.seen.started, [{ display: 3 }]);
  assert.equal(of('snapshot')[0].landmarks, true);
  host.rest();
  assert.equal(eyes.seen.stopped, 1);
  await host.observe();
  assert.equal(eyes.seen.started.length, 1, 'a read with no task on starts nothing');
});

test('a driver that can’t is never asked, and eyes that fail are no eyes', async () => {
  const old = setUp({ features: [] });
  await old.host.observe();
  assert.equal('landmarks' in old.of('snapshot')[0], false);
  assert.equal(await old.host.around(PLAYER), '');
  assert.equal(old.of('windows').length, 0);
  const set = await old.host.execute({ action: 'type', id: 1, text: '10%' }, PLAYER, {});
  assert.equal(set.ok, false);
  assert.match(set.detail, /can’t be set to a number here/);
  assert.equal(old.calls.some(([cmd]) => /type|key|press|setValue|act/.test(cmd)), false, 'and nothing is typed at it');

  const broken = { watching: true, start: async () => { throw new Error('no'); }, stop: () => undefined, settled: async () => { throw new Error('no'); }, changedSince: () => null, looks: async () => { throw new Error('no'); } };
  const { host } = setUp({ eyes: broken });
  const pressed = await host.execute({ action: 'click', id: 0 }, PLAYER, { verify: true });
  assert.equal(pressed.ok, true, pressed.detail);
  assert.equal(await host.looks(PLAYER), null);
});

test('an amount is set and read back, by what the driver says of it', async () => {
  const said = async (answer, text = '10%') => {
    const { host, calls } = setUp({ answers: { action: answer, act: answer, setValue: answer } });
    return { result: await host.execute({ action: 'type', id: 1, text }, PLAYER, {}), calls };
  };
  const { result, calls } = await said({ value: 10, percent: 10, min: 0, max: 100, landed: true });
  assert.deepEqual([result.ok, result.detail], [true, 'it’s at 10 now']);
  assert.ok(calls.some(([, params]) => JSON.stringify(params ?? {}).includes('"10%"')));
  assert.match((await said({ value: 0.5, percent: 50, min: 0, max: 1, landed: true })).result.detail, /it’s at 0\.5 \(50%\) now/);
  const short = (await said({ value: 35, percent: 35, min: 0, max: 100, landed: false })).result;
  assert.deepEqual([short.ok, short.detail], [false, 'It only got to 35.']);
  assert.equal((await said({})).result.ok, false, 'one that doesn’t say where it is isn’t done');
  assert.match((await said(new Error('that control is gone'))).result.detail, /wasn’t set: that control is gone/);
});

test('come to rest by eye, a step is read once; what the eyes can’t tell is read as before', async () => {
  const on = screen([{ ...PLAYER.elements[0], label: 'Shuffle on' }, PLAYER.elements[1]], { snapshot: 2 });
  const reads = async (eyes) => {
    const it = setUp({ eyes, answers: { snapshot: () => on } });
    const result = await it.host.execute({ action: 'click', id: 0 }, PLAYER, { verify: true });
    assert.equal(result.changed, true, JSON.stringify(result).slice(0, 200));
    return it.of('snapshot').length;
  };
  const seen = fakeEyes({ settled: { settled: true, changed: true, ms: 90 }, since: { changed: true, sure: true, rects: [] } });
  assert.equal(await reads(seen), 1);
  assert.equal(seen.seen.asked[0].since, 1000, 'from before the press, so nothing it did is missed');
  const blind = await reads(null);
  assert.ok(blind > 1);
  assert.equal(await reads(fakeEyes({ settled: null })), blind);
});

test('something seen away from the control is worth a look, and no proof; its own flash is nothing', async () => {
  const press = async (rects) => {
    const { host } = setUp({ eyes: fakeEyes({ settled: { settled: true, changed: true, ms: 90 }, since: () => ({ changed: true, sure: true, rects }) }) });
    return host.execute({ action: 'click', id: 0 }, PLAYER, { verify: true });
  };
  const away = await press([box(400, 200, 300, 300)]);
  assert.equal(away.unseen, true);
  assert.match(away.changes, /look for whether/);
  assert.notEqual(away.changed, true);
  const flash = await press([box(95, 95, 90, 40)]);
  assert.notEqual(flash.changes, away.changes);
  const dot = await press([box(700, 700, 8, 8)]);
  assert.notEqual(dot.changes, away.changes, 'a caret or a dot');
});

test('looks go to the model for named controls alone, never a password’s, and are asked once a read', async () => {
  const eyes = fakeEyes({ looks: new Map([[0, { bold: true }]]) });
  let asked = 0;
  const { looks } = eyes;
  eyes.looks = async (boxes) => ((asked += 1), looks(boxes));
  const { host } = setUp({ eyes });
  const shown = screen([...PLAYER.elements, { id: 2, role: 'password', label: 'Password', frame: box(1, 1) }, { id: 3, role: 'button', label: '', frame: box(2, 2) }]);
  assert.ok(await host.looks(shown));
  assert.deepEqual(eyes.seen.boxes.map(({ id }) => id), [0, 1]);
  await host.looks(shown);
  assert.equal(asked, 1);
  assert.equal(await host.looks({ ...shown, snapshot: 9, desktop: true }), null);
});

test('a code that came by text is taken out of the landmarks and the windows round it too', async () => {
  const codes = { hiding: true, ready: true, scrub: (text) => String(text).replace(/\b\d{6}\b/g, '[code]') };
  const { host } = setUp({
    codes,
    answers: {
      snapshot: { ...PLAYER, landmarks: [{ id: 0, role: 'button', label: 'Shuffle' }, { role: 'text', text: 'Your code is 482913' }] },
      windows: { windows: [{ app: 'Messages', pid: 9, title: 'Your code is 482913', state: 'covered' }, { app: 'Music', pid: 7, title: 'Player', state: 'front' }] }
    }
  });
  const { snapshot } = await host.observe();
  assert.equal(JSON.stringify(snapshot).includes('482913'), false);
  assert.match(snapshot.landmarks[1].text, /\[code\]/);
  const around = await host.around(snapshot);
  assert.match(around, /Messages/);
  assert.doesNotMatch(around, /482913/);
});

test('a nameless button is judged by the name the model reads for it, never clicked as a button with none', async () => {
  const mail = { ...PLAYER, elements: [{ id: 0, role: 'button', label: '', frame: box(1, 1) }, { id: 1, role: 'textfield', label: '', placeholder: 'Enter your zip', frame: box(1, 90) }], landmarks: [{ id: 0, role: 'button', label: 'Send', frame: box(1, 1) }, { id: 1, role: 'textfield', label: 'Postcode', frame: box(1, 90) }] };
  const { host } = setUp({ answers: { snapshot: mail } });
  const { snapshot } = await host.observe();
  assert.match(landmarkText(snapshot), /Send/);
  assert.equal(classify({ action: 'click', id: 0 }, { screen: snapshot, goal: 'write to Sam', platform: 'darwin' }).category, 'sensitive');
  assert.equal(snapshot.elements[1].label, '', 'a field with a hint in it goes by that');
});

/** What the host makes of a window whose controls (role, name, more) have these names beside them. */
async function readOf(controls, { partial = false, app = 'Safari' } = {}) {
  const elements = controls.map(([role, label, , more = {}], id) => ({ id, role, label, frame: box(1, 40 * id), ...more }));
  const landmarks = controls.map(([role, label, beside], id) => ({ id, role, label: label || beside })).filter(() => !partial);
  const { host } = setUp({ answers: { snapshot: { ...PLAYER, app: { name: app, pid: 7 }, elements, landmarks, ...(partial ? { partial } : {}) } } });
  return (await host.observe()).snapshot;
}
const kind = (action, screen) => classify(action, { screen, goal: 'fill in the form', platform: 'darwin' });

test('the words beside a field never let its Enter go unasked beside a button that buys', async () => {
  for (const name of ['Street address', 'Website', 'Location', 'Search']) {
    const form = await readOf([['textfield', '', name, { focused: true }], ['button', 'Place your order']]);
    assert.equal(form.elements[0].label, name, 'the model reads it by that name');
    assert.equal(kind({ action: 'type', id: 0, text: 'x', enter: true }, form).category, 'sensitive', name);
  }
  // Named so by the app itself, a street address is no address bar either; a search box and a browser's own bar are.
  const own = async (name) => kind({ action: 'type', id: 0, text: 'x', enter: true }, await readOf([['textfield', name, ''], ['button', 'Place your order']])).category;
  assert.deepEqual(await Promise.all(['Email address', 'Street address', 'Website'].map(own)), ['sensitive', 'sensitive', 'sensitive']);
  assert.deepEqual(await Promise.all(['Search products', 'Smart Search Field', 'Address and search bar', 'Search or enter address'].map(own)), ['browse', 'browse', 'browse', 'browse']);
});

test('names missing from a read cut short are no change on screen, and don’t undo a yes', async () => {
  const controls = [['textfield', '', 'Name'], ['popup', '', 'Repeat'], ['button', '', 'Send'], ['button', 'Refresh', '']];
  const whole = await readOf(controls);
  const short = await readOf(controls, { partial: true });
  assert.equal(short.elements[2].label, '');
  assert.equal(screenChanges(whole, short).changed, false);
  assert.equal(screenChanges(short, whole).changed, false);
  assert.equal(screenShape(whole), screenShape(short));
  assert.deepEqual(stillMeant({ action: 'click', id: 2 }, whole, short), { action: { action: 'click', id: 2 }, same: true, window: false });
  // Read whole, another name in its place is another control.
  const other = await readOf([['textfield', '', 'Name'], ['popup', '', 'Repeat'], ['button', '', 'Delete'], ['button', 'Refresh', '']]);
  assert.equal(stillMeant({ action: 'click', id: 2 }, whole, other).action, null);
  assert.equal(stillMeant({ action: 'click', id: 2 }, whole, { ...other, partial: true }).action, null);
  assert.equal(screenChanges(whole, other).changed, true);
});

test('a box named Message beside it is a message’s, whatever its hint says: Enter in it is asked about, and written down', async () => {
  const page = await readOf([['textarea', '', 'Message', { placeholder: 'Write something nice…', focused: true, value: 'hello there' }], ['button', '', '']]);
  const enter = { action: 'press', keys: 'enter' };
  assert.equal(kind(enter, page).category, 'sensitive');
  assert.match(effectOf(enter, page, kind(enter, page).reason), /^\["send","safari".*"hello there"\]$/);
});

test('a film playing in a window worked on behind yours doesn’t hide that its app takes no clicks there', async () => {
  const frame = { x: 0, y: 0, w: 640, h: 480 };
  const shot = { ...PLAYER, window: { ...PLAYER.window, frame }, elements: [{ id: 0, role: 'image', label: 'Next', frame: { x: 500, y: 400, w: 80, h: 30 }, actions: [], depth: 2 }] };
  const eyes = fakeEyes({ since: () => ({ changed: false, sure: false, rects: [{ x: 10, y: 10, w: 300, h: 200 }] }) });
  let front = 9;
  const { host, of } = setUp({ eyes, answers: { snapshot: shot, frontmost: () => ({ app: { name: front === 7 ? 'Music' : 'Other', pid: front } }), act: new Error('no such action') }, activate: async () => { front = 7; }, behind: () => true });
  const click = async () => host.execute({ action: 'click', id: 0 }, (await host.observe()).snapshot, { verify: true });
  assert.equal((await click()).unseen, true);
  const sent = of('activate').length;
  await click();
  assert.equal(front === 7 || of('activate').length > sent, true, 'the next click is a hand’s, with the app in front');
});
