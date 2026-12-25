// Windows in the halves and corners of a screen, meeting with none over another (tiles.js, voice-runner.js arrange),
// and what's said once a task is done (brief-done.js). 2026-12-24: Spotify, which goes no narrower than 800 points, was
// put in a half of 756 and left lying over VS Code; asked to fix it, twice, he did the same again, said he couldn't see
// it, and spoke of their scripts, their lights and their projector.
import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangedLine, overlaps, PLACES, sharePlace, tightLine, tileFrames } from '../desktop/src/main/tiles.js';
import { briefly } from '../desktop/src/main/brief-done.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';
import { parseSequence } from '../desktop/src/main/voice-commands.js';
import { createTools, outcomeText } from '../desktop/src/main/mcp/tools.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { namesThing } from '../desktop/src/main/script-words.js';
import { shortOf } from '../desktop/src/main/agent/loop.js';
import { windowMoved, withoutWindows } from '../desktop/src/main/agent/window-checks.js';

/** The user's own screen that evening. */
const AREA = { x: 0, y: 34, width: 1512, height: 883 };
const SCREEN = { id: 1, internal: true, primary: true, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: AREA };
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const apart = (frames) => frames.every((one, i) => frames.slice(i + 1).every((other) => !overlaps(one, other)));

test('halves and corners cover the screen exactly, and meet', () => {
  assert.deepEqual(tileFrames(AREA, [{ where: 'left' }, { where: 'right' }]), [{ x: 0, y: 34, w: 756, h: 883 }, { x: 756, y: 34, w: 756, h: 883 }]);
  const corners = tileFrames(AREA, CORNERS.map((where) => ({ where })));
  assert.deepEqual(corners[0], { x: 0, y: 34, w: 756, h: 441 });
  assert.deepEqual(corners[3], { x: 756, y: 475, w: 756, h: 442 });
  assert.ok(apart(corners));
  assert.equal(corners.reduce((all, { w, h }) => all + w * h, 0), 1512 * 883, 'none of the screen is left over');
  assert.deepEqual(tileFrames(AREA, [{ where: 'top' }, { where: 'bottom' }]).map(({ y, h }) => [y, h]), [[34, 441], [475, 442]]);
});

test('a window that goes no smaller moves the line, on either side, and the rest take what’s left', () => {
  assert.deepEqual(tileFrames(AREA, [{ where: 'left', minW: 800 }, { where: 'right' }]).map(({ x, w }) => [x, w]), [[0, 800], [800, 712]]);
  assert.deepEqual(tileFrames(AREA, [{ where: 'left' }, { where: 'right', minW: 800 }]).map(({ x, w }) => [x, w]), [[0, 712], [712, 800]]);
  const four = tileFrames(AREA, [{ where: 'top-left', minW: 800, minH: 600 }, ...CORNERS.slice(1).map((where) => ({ where }))]);
  assert.ok(apart(four));
  assert.deepEqual(four[3], { x: 800, y: 634, w: 712, h: 283 });
  // Too big for one screen between them: each keeps its side, still on the screen.
  const crowded = tileFrames(AREA, [{ where: 'left', minW: 900 }, { where: 'right', minW: 900 }]);
  assert.deepEqual(crowded.map(({ x, w }) => [x, w]), [[0, 756], [612, 900]]);
  assert.ok(sharePlace('left', 'top-left') && sharePlace('top', 'top-left') && !sharePlace('left', 'top-right') && !sharePlace('top-left', 'bottom-right'));
});

test('what was arranged is said in a few words', () => {
  const at = (name, where, frame, more = {}) => ({ name, where, frame, area: AREA, ...more });
  const [left, right] = tileFrames(AREA, [{ where: 'left' }, { where: 'right' }]);
  assert.equal(arrangedLine([at('Notes', 'left', left), at('Safari', 'right', right)]), 'Notes’s on the left and Safari’s on the right, half each.');
  const [wide, rest] = tileFrames(AREA, [{ where: 'left', minW: 800 }, { where: 'right' }]);
  assert.equal(arrangedLine([at('Spotify', 'left', wide, { minW: 800 }), at('Code', 'right', rest)]), 'Spotify’s on the left and Code’s on the right, edge to edge. Spotify won’t go narrower than 53% of the screen.');
  assert.match(tightLine([at('Spotify', 'left', wide, { over: true }), at('Code', 'right', right, { over: true })]), /^Spotify and Code won’t go small enough to fit together, so they still overlap\.$/);
});

/** Of the checks below, those about a place. */
const WINDOW_ITEMS = new Set(['Spotify is on the left half and VS Code is on the right half', 'Spotify and Visual Studio Code are side by side, not overlapping', 'Both windows are visible']);

/**
 * A screen of windows that really move, each with the least size it will go, one over another: an app brought forward
 * brings all of its own, as they were. `raises`: the driver can bring one window forward by itself (one from before
 * 2026-12-24 can't).
 */
function desk(windows, { displays = [SCREEN], platform = 'darwin', raises = true } = {}) {
  const open = windows.map((one, i) => ({ pid: 40 + windows.findIndex(({ app }) => app === one.app), at: i, title: '', frame: { x: 200, y: 100, w: 1000, h: 700 }, minW: 0, minH: 0, ...one }));
  const calls = [];
  const lines = [];
  let front = open[0];
  /** Front to back. */
  let stack = [...open];
  const lift = (which) => { stack = [...stack.filter(which), ...stack.filter((one) => !which(one))]; };
  const find = ({ pid, title }) => {
    const found = stack.find((one) => one.pid === pid && (!title || one.title.includes(title)));
    if (!found) throw new Error(`none of its windows has “${title}” in its title`);
    return found;
  };
  const runner = createVoiceRunner({
    driver: {
      call: async (cmd, params) => {
        calls.push([cmd, params]);
        if (cmd === 'frontmost') return { app: { name: front.app, pid: front.pid } };
        if (cmd === 'apps') return { apps: open.map(({ app, pid }) => ({ name: app, pid, path: `/Applications/${app}.app` })) };
        if (cmd === 'window') return { frame: { ...find(params).frame }, minimized: false, fullscreen: false };
        if (cmd === 'windows') {
          if (platform !== 'darwin') throw new Error('unknown command');
          return { windows: stack.filter(({ pid }) => !params?.pid || pid === params.pid).map(({ pid, app, title, frame, state = 'visible' }) => ({ pid, app, title, frame: { ...frame }, state, ...(state === 'fullscreen' ? { fullscreen: true } : {}) })) };
        }
        if (cmd === 'activateApp') lift(({ pid }) => pid === params.pid);
        if (cmd === 'placeWindow') {
          const one = find(params);
          if (params.raise && raises) lift((other) => other === one);
          one.frame = { x: params.x, y: params.y, w: Math.min(Math.max(params.w, one.minW), one.maxW ?? Infinity), h: Math.min(Math.max(params.h, one.minH), one.maxH ?? Infinity) };
          return { frame: { ...one.frame }, shown: true, raised: false };
        }
        return {};
      }
    },
    dispatch: async () => ({ ok: true, label: '', detail: '' }), canPost: () => true, onJester: () => undefined,
    run: async (file, args) => {
      if (file === 'open' && args[0] === '-a') {
        front = stack.find(({ app }) => args[1].includes(app)) || front;
        lift(({ app }) => app === front.app);
      }
      return '';
    },
    installed: () => [], platform, wait: async () => undefined, displays: () => displays, log: (...parts) => lines.push(parts.join(' '))
  });
  return { runner, open, calls, lines, order: () => stack.map(({ app, title }) => title || app), moves: () => calls.filter(([cmd]) => cmd === 'placeWindow').length, frames: () => open.map(({ frame }) => frame) };
}
const SPOTIFY = { app: 'Spotify', minW: 800, minH: 600 };
const CODE = { app: 'Code', title: 'path.js — jester-extension' };

test('that evening again: Spotify on the left and VS Code on the right meet at Spotify’s edge, whichever goes first', async () => {
  for (const windows of [[{ app: 'Spotify', where: 'left' }, { app: 'Code', window: 'jester-extension', where: 'right' }], [{ app: 'Code', window: 'jester-extension', where: 'right' }, { app: 'Spotify', where: 'left' }]]) {
    const at = desk([SPOTIFY, CODE]);
    const done = await at.runner.arrange({ windows });
    assert.equal(done.ok, true);
    assert.match(done.text, /edge to edge\. Spotify won’t go narrower than 53% of the screen\.$/);
    assert.deepEqual(at.frames().map(({ x, w }) => [x, w]), [[0, 800], [800, 712]]);
    assert.ok(at.moves() <= 3, `${at.moves()} moves`);
    // "They overlap, fix it": the same again leaves them right.
    await at.runner.arrange({ windows });
    assert.deepEqual(at.frames().map(({ x, w }) => [x, w]), [[0, 800], [800, 712]]);
  }
});

test('put one at a time, by voice or by a plan’s steps, they’re fitted together all the same', async () => {
  const at = desk([SPOTIFY, CODE]);
  assert.match((await at.runner.run('Put Spotify on the left')).outcome.text, /^Spotify: left half, as near as its size allows$/);
  const second = await at.runner.place({ app: 'Code', window: 'jester-extension', where: 'right' });
  assert.match(second.text, /right half, edge to edge with what’s beside it$/);
  assert.equal(second.note, 'Spotify won’t go narrower than 53% of the screen.');
  assert.deepEqual(at.frames().map(({ x, w }) => [x, w]), [[0, 800], [800, 712]]);
  // Another takes Spotify's side: an exact half again, for both.
  const swapped = desk([SPOTIFY, CODE, { app: 'Notes' }]);
  await swapped.runner.arrange({ windows: [{ app: 'Spotify', where: 'left' }, { app: 'Code', where: 'right' }] });
  await swapped.runner.place({ app: 'Notes', where: 'left' });
  assert.deepEqual(swapped.frames().slice(1).map(({ x, w }) => [x, w]), [[756, 756], [0, 756]]);
});

test('one line across for both columns when it fits; one for each when it doesn’t, so four that fit never overlap', async () => {
  // Spotify's least height (600) and Slack's (400) are more than the screen between them, but they're in different columns.
  const SLACK = { app: 'Slack', minW: 668, minH: 400 };
  const at = desk([{ app: 'Notes' }, SLACK, SPOTIFY, { app: 'Safari' }]);
  const done = await at.runner.arrange({ windows: ['Notes', 'Slack', 'Spotify', 'Safari'].map((app, i) => ({ app, where: CORNERS[i] })) });
  assert.ok(apart(at.frames()), JSON.stringify(at.frames()));
  assert.match(done.text, /edge to edge\. Spotify won’t go narrower than 53%/);
  assert.deepEqual(at.frames().map(({ y, h }) => [y, h]), [[34, 283], [34, 441], [317, 600], [475, 442]]);
  for (const [i, where] of CORNERS.entries()) {
    const across = tileFrames(AREA, CORNERS.map((spot, n) => ({ where: spot, minH: n === i ? 600 : n === 3 - i ? 500 : 0 })));
    assert.ok(apart(across), where);
    const down = tileFrames(AREA, CORNERS.map((spot, n) => ({ where: spot, minW: n === i ? 900 : n === 3 - i ? 800 : 0 })));
    assert.ok(apart(down), where);
    for (const frames of [across, down]) assert.equal(frames.reduce((all, { w, h }) => all + w * h, 0), 1512 * 883, 'and none of the screen is left over');
  }
  // Too tall for one column: that one overlaps, and the other's still right.
  const [first, , third] = tileFrames(AREA, [{ where: 'top-left', minH: 600 }, { where: 'top-right' }, { where: 'bottom-left', minH: 600 }, { where: 'bottom-right' }]);
  assert.ok(overlaps(first, third) || first.y + first.h <= third.y + third.h);
  // A half that runs the whole way has one edge.
  const spans = tileFrames(AREA, [{ where: 'top-left', minH: 300 }, { where: 'top-right', minH: 500 }, { where: 'bottom', minH: 500 }]);
  assert.equal(spans.length, 3);
});

test('what they asked to see is brought in front of the app’s other windows', async () => {
  const school = { app: 'Code', title: 'notes.md — school', frame: { x: 0, y: 34, w: 1512, h: 883 } };
  for (const raises of [true, false]) {
    for (const windows of [[{ app: 'Spotify', where: 'left' }, { app: 'Code', window: 'jester-extension', where: 'right' }], [{ app: 'Code', window: 'jester-extension', where: 'right' }, { app: 'Spotify', where: 'left' }]]) {
      const at = desk([school, CODE, SPOTIFY], { raises });
      const done = await at.runner.arrange({ windows });
      const seen = at.order().slice(0, 2).sort().join();
      if (raises) {
        assert.equal(done.ok, true, done.text);
        assert.equal(seen, `Spotify,${CODE.title}`, 'the two of them, over the other window');
        assert.deepEqual(at.frames().slice(1).map(({ x, w }) => [x, w]), [[800, 712], [0, 800]]);
      } else assert.equal(done.ok, false, `one from before it could: said, not called done: ${done.text}`);
      if (!raises) assert.match(done.text, /still behind another window\.$/);
    }
  }
  // Nothing in the way: no window is touched twice for it.
  const plain = desk([{ app: 'Notes' }, { app: 'Safari' }]);
  await plain.runner.arrange({ windows: [{ app: 'Notes', where: 'left' }, { app: 'Safari', where: 'right' }] });
  assert.equal(plain.moves(), 2);
});

test('a window something else has hidden since takes no share of the screen', async () => {
  const at = desk([SPOTIFY, { app: 'Chrome' }, { app: 'Notes' }]);
  await at.runner.place({ app: 'Spotify', where: 'left' });
  await at.runner.place({ app: 'Chrome', where: 'full' });
  const { text, note } = await at.runner.place({ app: 'Notes', where: 'right' });
  assert.deepEqual([at.frames()[2].x, at.frames()[2].w, note], [756, 756, undefined], text);
});

test('a window the user has moved since is left where they put it', async () => {
  const at = desk([SPOTIFY, CODE]);
  await at.runner.place({ app: 'Code', where: 'right' });
  at.open[1].frame = { x: 300, y: 200, w: 500, h: 400 };
  await at.runner.place({ app: 'Spotify', where: 'left' });
  assert.deepEqual(at.open[1].frame, { x: 300, y: 200, w: 500, h: 400 });
});

test('four windows in the four corners, one of them bigger than a corner', async () => {
  const at = desk([{ app: 'Notes' }, { app: 'Safari' }, SPOTIFY, { app: 'Mail' }]);
  const done = await at.runner.arrange({ windows: ['Notes', 'Safari', 'Spotify', 'Mail'].map((app, i) => ({ app, where: CORNERS[i] })) });
  assert.equal(done.ok, true);
  assert.match(done.text, /^Notes’s top left, Safari’s top right, Spotify’s bottom left and Mail’s bottom right, edge to edge\. Spotify won’t/);
  assert.ok(apart(at.frames()), JSON.stringify(at.frames()));
  assert.deepEqual(at.frames()[2], { x: 0, y: 317, w: 800, h: 600 });
  const plain = desk([{ app: 'Notes' }, { app: 'Safari' }, { app: 'Mail' }, { app: 'Maps' }]);
  assert.equal((await plain.runner.arrange({ windows: ['Notes', 'Safari', 'Mail', 'Maps'].map((app, i) => ({ app, where: CORNERS[i] })) })).text, 'Notes’s top left, Safari’s top right, Mail’s bottom left and Maps’s bottom right.');
  assert.equal(plain.moves(), 4, 'each moved once');
});

test('what can’t be arranged is said, and nothing’s moved for it', async () => {
  const at = desk([SPOTIFY, CODE]);
  assert.match((await at.runner.arrange({ windows: [{ app: 'Spotify', where: 'left' }, { app: 'Code', where: 'top-left' }] })).text, /same part of the screen/);
  assert.match((await at.runner.arrange({ windows: [{ app: 'Code', where: 'left' }, { app: 'code', where: 'right' }] })).text, /twice, with nothing to tell its windows apart/);
  assert.match((await at.runner.arrange({ windows: [{ app: 'Code', where: 'somewhere' }] })).text, /isn’t a place for a window/);
  assert.equal(at.moves(), 0);
  const open = await at.runner.arrange({ windows: [] });
  assert.equal(open.open, true);
  assert.match(open.text, /^Spotify\nCode: “path\.js — jester-extension”$/);
  // One there and one not: what moved, and what didn't.
  const part = await at.runner.arrange({ windows: [{ app: 'Spotify', where: 'left' }, { app: 'Code', window: 'nothing like it', where: 'right' }] });
  assert.equal(part.ok, false);
  assert.match(part.text, /^Spotify’s on the left.*Couldn’t find/);
  const both = desk([{ app: 'Spotify', minW: 900 }, { app: 'Code', minW: 900 }]);
  assert.match((await both.runner.arrange({ windows: [{ app: 'Spotify', where: 'left' }, { app: 'Code', where: 'right' }] })).text, /won’t go small enough to fit together, so they still overlap/);
  // One that won't grow isn't called half; and where the windows can't be listed, that's said, not "none are open".
  const small = desk([{ app: 'Calculator', maxW: 230, maxH: 400 }, CODE]);
  assert.equal((await small.runner.arrange({ windows: [{ app: 'Calculator', where: 'left' }, { app: 'Code', where: 'right' }] })).text, 'Calculator’s on the left and Code’s on the right. Calculator won’t go any bigger.');
  const pc = await desk([SPOTIFY, CODE], { platform: 'win32' }).runner.arrange({});
  assert.equal(pc.ok, false);
  assert.match(pc.text, /can’t tell which windows are open/);
});

const MONITOR = { id: 2, internal: false, primary: false, bounds: { x: 1512, y: 0, width: 1920, height: 1080 }, workArea: { x: 1512, y: 25, width: 1920, height: 1055 } };

test('with two screens, the ones put together go on one of them: the first one’s', async () => {
  const two = () => desk([SPOTIFY, { ...CODE, frame: { x: 1700, y: 100, w: 1000, h: 700 } }], { displays: [SCREEN, MONITOR] });
  const windows = [{ app: 'Spotify', where: 'left' }, { app: 'Code', where: 'right' }];
  const together = [[0, 800], [800, 712]];
  const by = two();
  await by.runner.arrange({ windows });
  assert.deepEqual(by.frames().map(({ x, w }) => [x, w]), together);
  const spoken = two();
  await spoken.runner.run('Put Spotify and Code side by side');
  assert.deepEqual(spoken.frames().map(({ x, w }) => [x, w]), together);
  // Said as two moves, or as four corners, they still go together.
  for (const said of ['Put Spotify on the left and Code on the right', 'Spotify left, Code right']) {
    const each = two();
    await each.runner.run(said);
    assert.deepEqual(each.frames().map(({ x, w }) => [x, w]), together, said);
  }
  const four = desk([{ app: 'Notes' }, { app: 'Safari' }, { app: 'Mail' }, { app: 'Maps' }].map((one, i) => ({ ...one, frame: { x: i % 2 ? 1700 : 100, y: 100, w: 700, h: 500 } })), { displays: [SCREEN, MONITOR] });
  await four.runner.run('Put Notes in the top left, Safari in the top right, Mail in the bottom left and Maps in the bottom right');
  assert.ok(four.frames().every(({ x, w }) => x + w <= 1512), JSON.stringify(four.frames()));
  assert.ok(apart(four.frames()));
  // Named, a screen is that one, and each pair keeps to its own.
  const named = two();
  await named.runner.arrange({ windows: [{ ...windows[0], screen: 'monitor' }, { ...windows[1], screen: 'laptop' }] });
  assert.deepEqual(named.frames().map(({ x, w }) => [x, w]), [[1512, 960], [756, 756]]);
  // One said by itself is still put on the screen it's on.
  const alone = two();
  await alone.runner.run('Put Spotify on the left');
  await alone.runner.place({ app: 'Code', where: 'right' });
  assert.deepEqual(alone.frames()[1], { x: 2472, y: 25, w: 960, h: 1055 });
});

test('only a window really beside it is fitted to: not a hidden one, and one whose title has changed still is', async () => {
  for (const state of ['hidden', 'minimized', 'elsewhere', 'fullscreen']) {
    const at = desk([SPOTIFY, CODE]);
    await at.runner.place({ app: 'Spotify', where: 'left' });
    at.open[0].state = state;
    await at.runner.place({ app: 'Code', where: 'right' });
    assert.deepEqual(at.frames().map(({ x, w }) => [x, w])[1], [756, 756], `${state}: an exact half, with nothing there to meet`);
  }
  for (const platform of ['darwin', 'win32']) {
    const at = desk([CODE, { ...SPOTIFY, title: 'Spotify' }], { platform });
    await at.runner.place({ pid: at.open[0].pid, name: 'Code', window: 'path.js', where: 'right' });
    if (platform === 'darwin') at.open[0].title = 'README.md — jester-extension';
    await at.runner.place({ pid: at.open[1].pid, name: 'Spotify', where: 'left' });
    assert.deepEqual(at.frames().map(({ x, w }) => [x, w]), [[800, 712], [0, 800]], platform);
  }
});

test('corners and "side by side", said plainly, need no model', () => {
  const apps = ['Spotify', 'Notes', 'Activity Monitor'];
  const placesOf = (text) => parseSequence(text, { apps, platform: 'darwin' }).map((step) => (step.kind === 'place' ? `${step.app}:${step.where}` : step.kind)).join(' ');
  assert.equal(placesOf('Put Spotify in the top left corner'), 'Spotify:top-left');
  assert.equal(placesOf('Put Spotify in the bottom-right corner and Notes in the top right'), 'Spotify:bottom-right Notes:top-right');
  assert.equal(placesOf('Move Notes to the bottom half of the screen'), 'Notes:bottom');
  assert.equal(placesOf('Put Spotify and Notes side by side'), 'Spotify:left Notes:right');
  assert.equal(placesOf('split the screen between Spotify and Notes'), 'Spotify:left Notes:right');
  assert.equal(placesOf('Put Spotify on the left'), 'Spotify:left');
  assert.equal(placesOf('Put Spotify on top'), 'unknown', 'on top of the others isn’t the top half');
  // A corner that isn't said which is neither the middle nor a whole half.
  for (const vague of ['Put Spotify in the corner', 'Put Spotify in the left corner', 'Put Spotify in the top corner', 'Move Notes to a quarter of the screen']) assert.doesNotMatch(placesOf(vague), /:/, vague);
});

test('his model’s tool: said as it went with no second go to the model; an older Mac does it by hand', async () => {
  const asked = [];
  const ran = [];
  const run = async (sentence, more) => (ran.push([sentence, more.where]), { outcome: { ok: true, text: 'Done.' } });
  const list = [{ app: 'Spotify', where: 'left' }, { app: 'Code', window: 'jester-extension', where: 'right', screen: 'laptop' }];
  const tools = createTools({ run, windows: async (request) => (asked.push(request), request.windows.length ? { ok: true, text: 'Both are half each.' } : { ok: true, open: true, text: 'Notes' }) });
  assert.deepEqual(tools.defs({ computer: 'Mac' }).find(({ name }) => name === 'arrange_windows').input_schema.properties.windows.items.properties.where.enum, [...PLACES]);
  assert.deepEqual(await tools.call('arrange_windows', { windows: list }), { ok: true, text: 'Both are half each.', say: 'Both are half each.' });
  assert.deepEqual(asked, [{ windows: list }]);
  const open = await tools.call('arrange_windows', {});
  assert.ok(open.phrase && open.untrusted, 'titles are other people’s words, for his model to choose from');
  assert.deepEqual(ran, []);
  const older = createTools({ run, windows: async () => ({ ok: false, off: true }) });
  await older.call('arrange_windows', { windows: list });
  assert.deepEqual(ran, [['Put the Spotify window on the left half, and Put the Code window titled “jester-extension” on the right half of the laptop screen.', 'computer']]);
  assert.equal((await older.call('arrange_windows', { windows: list })).phrase, true, 'done by hand, how it went is his model’s to say');
  // With something else asked for, its line doesn't end his turn; and a time in their words is nothing to it.
  const more = await tools.call('arrange_windows', { windows: list, more: true }, { said: 'at 9 I have class, so put Spotify on the left and Code on the right, and what’s the weather?' });
  assert.ok(more.ok && more.phrase && !more.say && more.text.startsWith('Both are half each. Now do or answer the rest'), more.text);
  assert.ok(!createTools({ run }).defs({ computer: 'Mac' }).some(({ name }) => name === 'arrange_windows'), 'offered only where it can be done');
  assert.equal((await createRemoteHands().for('chat', () => '').commands.windows({ windows: list })).ok, false, 'no Mac is said');
});

test('where a window landed isn’t looked for again in the screen’s words', async () => {
  const looked = [];
  /** As a task has them: each where it landed (window-checks.js). */
  const at = { left: { x: 0, y: 34, w: 756, h: 883 }, right: { x: 756, y: 34, w: 756, h: 883 } };
  const run = (trace, doneWhen) => ({
    put: trace.map(({ action, app }, id) => ({ app: action.app || app, name: action.app || app, window: action.window || '', id, pid: id, display: 1, frame: at[action.where] })), tiles: [], windowNote: '', windowsAs: '',
    goal: 'put Spotify on the left', model: async () => ({ json: {} }), host: {}, wait: async () => undefined, trace, doneWhen, next: { app: { name: 'Code' }, elements: [], text: '' }, platform: 'darwin', webDid: [], onStep: () => undefined,
    verify: async ({ doneWhen: items }) => (looked.push(items), { missing: items })
  });
  const placed = [{ action: { action: 'place', where: 'left' }, app: 'Spotify' }];
  const windows = ['Spotify fills the left half', 'the two windows sit side by side', 'each window fills half the screen'];
  assert.deepEqual(await shortOf(run(placed, windows)), { missing: [], untold: false });
  assert.deepEqual(looked, [], 'no model asked');
  // What it said of anything else still is; and with no window placed, all of it.
  const rest = await shortOf(run(placed, [windows[0], 'Relax is playing']));
  assert.deepEqual(rest.missing, ['Relax is playing']);
  // Only the windows it moved, and only where they are: what else is in the same words is still looked for.
  const both = [...placed, { action: { action: 'place', where: 'right', app: 'Visual Studio Code', window: 'jester-extension' }, app: 'Spotify' }];
  const of = async (trace, item) => (looked.length = 0, await shortOf(run(trace, [item])), looked.length === 0);
  for (const item of ['Spotify is on the left half and VS Code is on the right half', 'Spotify and Visual Studio Code are side by side, not overlapping', 'Both windows are visible']) assert.equal(await of(both, item), WINDOW_ITEMS.has(item), item);
  for (const item of ['Relax is playing in the left window', 'the top email is open', 'Notes is on the right half', 'the Notes window is visible']) assert.equal(await of(both, item), false, item);
  // As it went that evening: macOS's own name for VS Code is "Code", and the model's for its window wasn't that. Three
  // looks and eight seconds each time, then "I think it’s done, but I couldn’t see it happen", with both in place.
  const live = [...placed, { action: { action: 'place', where: 'right', app: 'Code', window: 'anagram-jam' }, app: 'Code' }];
  for (const item of ['the Anagram Jam VS Code window fills the right half', 'VSCode fills the right half', 'Spotify and VS Code don’t overlap', "the windows don't overlap", 'they no longer overlap']) assert.equal(await of(live, item), true, item);
  for (const item of ['VS Code shows the same file', 'Xcode fills the right half']) assert.equal(await of(live, item), false, item);
});

/**
 * A task that has put these windows where its steps say, on a desk where they really move, and what one of its checks
 * then comes to: 'settled' (not looked for on the screen), 'looked for', or how they are, when that's what is to be said.
 */
async function checking(windows, steps, { displays, before = null, move = null } = {}) {
  const at = desk(windows, displays ? { displays } : {});
  if (before) await at.runner.place(before);
  const run = { goal: 'x', model: async () => ({ json: {} }), host: {}, wait: async () => undefined, platform: 'darwin', webDid: [], onStep: () => undefined, put: [], tiles: [], windowNote: '', windowsAs: '', trace: [], next: { app: { name: 'Code' }, elements: [], text: '' } };
  for (const [app, where, more = {}] of steps) {
    const action = { action: 'place', app, where, ...more };
    const { ok, note, tiles } = await at.runner.place({ screen: 'current', ...action });
    assert.equal(ok, true);
    windowMoved(run, action, app, { ok, note, tiles });
    run.trace.push({ action, app });
  }
  move?.(run, at);
  return async (item) => {
    const looked = [];
    Object.assign(run, { windowsAs: '', doneWhen: [item], verify: async ({ doneWhen }) => (looked.push(...doneWhen), { missing: [] }) });
    await shortOf(run);
    return looked.length ? 'looked for' : run.windowsAs || 'settled';
  };
}
const each = async (check, items, came) => {
  for (const item of items) assert.equal(await check(item), came, item);
};

test('"the same size", "don’t overlap": settled by where the windows landed, however it’s put', async () => {
  const NOTES = { app: 'Notes' };
  const SAFARI = { app: 'Safari' };
  const halves = await checking([NOTES, CODE], [['Notes', 'left'], ['Code', 'right', { window: 'jester-extension' }]]);
  await each(halves, [
    'VS Code and Notes take up the same space', 'Visual Studio Code is the same size as Notes', 'Both windows are the same size', 'VS Code and Notes are side by side, equal width, and don’t overlap',
    'the two windows sit side by side without overlapping', "the windows don't overlap", 'they no longer overlap', 'no windows overlap',
    'Notes is in the left half and VS Code is in the right half, not overlapping', 'Notes is in the left half and VS Code is in the right half with no overlap', 'each window is visible and not overlapping', 'side by side with no overlap',
    'Notes and VS Code are side by side, not on top of each other', 'the windows are side by side and not on top of one another', 'Notes is on the left half, not full screen'
  ], 'settled');
  // What's in them isn't them; and anything else in the same words is still looked for.
  await each(halves, [
    'the code is the same size in both windows', 'the code in both windows is the same size', 'the code is the same size', 'the text in Notes and VS Code is the same size', 'VS Code and Notes are the same size and Relax is playing',
    'Notes and VS Code are not the same size', 'both windows are the same size as before', 'Notes and VS Code show the same area of the map', 'Notes and VS Code are the same height as the screen', 'Notes is the same size as Safari',
    'Notes is no longer visible', 'Notes isn’t visible', 'Notes is not visible', 'the windows overlap'
  ], 'looked for');
  // Four, in the corners.
  const four = await checking([NOTES, SAFARI, { app: 'Mail' }, { app: 'Calendar' }], [['Notes', 'top-left'], ['Safari', 'top-right'], ['Mail', 'bottom-left'], ['Calendar', 'bottom-right']]);
  await each(four, ['Notes, Safari, Mail and Calendar are in the four corners without overlapping', 'the four windows are in the four corners and not overlapping', 'each window is in its own corner, not overlapping', 'no two windows overlap', 'none of the four windows overlap', 'none of them overlap', 'All four windows are the same size'], 'settled');
  assert.equal(await four('Both windows are the same size'), 'looked for', 'which two?');
  // Known by their makers' names too.
  const makers = await checking([{ app: 'Google Chrome' }, { app: 'Microsoft Word' }], [['Google Chrome', 'left'], ['Microsoft Word', 'right']]);
  await each(makers, ['Chrome and Word are side by side without overlapping', 'Chrome is on the left and Word is on the right, not overlapping', 'Chrome and Word are the same size'], 'settled');
  // Two windows of one app; and what's in those isn't them either.
  const twice = await checking([{ app: 'Code', title: 'one' }, { app: 'Code', title: 'two' }], [['Code', 'left', { window: 'one' }], ['Code', 'right', { window: 'two' }]]);
  assert.equal(await twice('Both Code windows are the same size'), 'settled');
  assert.equal(await twice('the code is the same size in both windows'), 'looked for');
  const pictures = await checking([{ app: 'Preview', title: 'logo.png' }, { app: 'Preview', title: 'banner.png' }], [['Preview', 'left', { window: 'logo.png' }], ['Preview', 'right', { window: 'banner.png' }]]);
  assert.equal(await pictures('the logo is the same width as the banner'), 'looked for');
});

test('what one window’s own least size rules out is said as it is, and only of the windows meant', async () => {
  const NOTES = { app: 'Notes' };
  // As it was that evening: Spotify at 800 points, VS Code at 712. "VS Code and Spotify now take up the same space" was untrue.
  const wide = await checking([SPOTIFY, CODE], [['Spotify', 'left'], ['Code', 'right']]);
  assert.equal(await wide('VS Code and Spotify take up the same space'), 'Spotify won’t go narrower than 53% of the screen, so they aren’t the same size.');
  assert.equal(await wide('Both windows are the same width'), 'Spotify won’t go narrower than 53% of the screen, so they aren’t the same width.');
  await each(wide, ['Both windows are the same height', "the windows don't overlap", 'Spotify and VS Code are side by side, not on top of each other'], 'settled');
  const tight = await checking([SPOTIFY, { app: 'Xcode', minW: 960 }], [['Spotify', 'left'], ['Xcode', 'right']]);
  assert.match(await tight('Spotify and Xcode are side by side without overlapping'), /^Spotify and Xcode won’t go small enough to fit together, so they still overlap\.$/);
  // One above the other, both widened for the one that won't shrink, are the same size; and its note is nothing to two others.
  const stacked = await checking([{ ...SPOTIFY, minH: 0 }, NOTES], [['Spotify', 'top-left'], ['Notes', 'bottom-left']]);
  assert.equal(await stacked('Spotify and Notes are the same size'), 'settled');
  const beside = await checking([SPOTIFY, NOTES, { app: 'Safari' }], [['Notes', 'top-left'], ['Safari', 'bottom-left']], { before: { app: 'Spotify', where: 'right', screen: 'current' } });
  assert.equal(await beside('Notes and Safari are the same size'), 'settled');
  // On two screens a half isn't a half; nor is a corner.
  const two = await checking([NOTES, { app: 'Safari', frame: { x: 1700, y: 100, w: 900, h: 700 } }], [['Notes', 'left'], ['Safari', 'right']], { displays: [SCREEN, MONITOR] });
  assert.equal(await two('Notes and Safari are the same size'), 'looked for');
  assert.equal(await two('the windows don’t overlap'), 'settled');
  const corner = await checking([NOTES, { app: 'Safari' }], [['Notes', 'left'], ['Safari', 'top-right']]);
  assert.equal(await corner('Both windows are the same size'), 'looked for');
});

test('windows moved again, beside one from before, or alone: where each is now is what counts', async () => {
  const NOTES = { app: 'Notes' };
  // One alone: the other may lie right across it. Beside one an earlier command left there, that's the other.
  const alone = await checking([NOTES, CODE], [['Notes', 'left']]);
  await each(alone, ['the windows don’t overlap', 'Both windows are the same size'], 'looked for');
  const joined = await checking([SPOTIFY, CODE], [['Code', 'right']], { before: { app: 'Spotify', where: 'left', screen: 'current' } });
  await each(joined, ['the windows are not overlapping', 'both windows are visible with no overlap'], 'settled');
  assert.equal(await joined('VS Code is the same size as Spotify'), 'looked for', 'Spotify wasn’t this task’s to move');
  // Put somewhere, then somewhere else: only where it went last. One in the middle counts by where it is, too.
  const again = await checking([{ ...SPOTIFY, minH: 0 }, NOTES], [['Spotify', 'left'], ['Notes', 'right'], ['Spotify', 'top'], ['Notes', 'bottom']]);
  await each(again, ['Both windows are the same size', 'they don’t overlap'], 'settled');
  const middle = await checking([NOTES, CODE], [['Code', 'left'], ['Notes', 'center']]);
  assert.equal(await middle('Notes and VS Code don’t overlap'), 'looked for', 'it lies over it');
  const full = await checking([NOTES, { app: 'Safari' }], [['Notes', 'full'], ['Safari', 'full', { screen: 'monitor' }]], { displays: [SCREEN, MONITOR] });
  assert.equal(await full('Notes and Safari are full size and not overlapping'), 'settled');
  const across = await checking([NOTES, { app: 'Safari' }], [['Notes', 'left'], ['Notes', 'left', { screen: 'monitor' }], ['Safari', 'right', { screen: 'monitor' }]], { displays: [SCREEN, MONITOR] });
  assert.equal(await across('Both windows are the same size'), 'settled', 'Notes is on the monitor now, and nowhere else');
  // A move that failed, and a host that doesn't say where they went: nothing's known, and nothing breaks.
  const failed = await checking([NOTES, CODE], [['Notes', 'left'], ['Code', 'right']], { move: (run) => windowMoved(run, { action: 'place', app: 'Notes', where: 'left' }, 'Notes', { ok: false }) });
  assert.equal(await failed('Both windows are the same size'), 'looked for');
  const untold = await checking([NOTES, CODE], [], { move: (run) => ['left', 'right'].forEach((where, i) => (run.trace.push({ action: { action: 'place', where }, app: ['Notes', 'Code'][i] }), windowMoved(run, { action: 'place', where }, ['Notes', 'Code'][i], { ok: true }))) });
  await each(untold, ['Both windows are the same size', 'they don’t overlap'], 'looked for');
  assert.equal(await untold('Notes fills the left half'), 'settled');
});

test('only what he’d say of the windows’ sizes goes, when it isn’t so: the rest of the sentence is still said', () => {
  const run = { put: [{ app: 'Spotify', name: 'Spotify' }, { app: 'Code', name: 'Code' }] };
  for (const [say, kept] of [
    ['They are the same size now. Clair de Lune is playing.', 'Clair de Lune is playing.'],
    ['Spotify and VS Code are the same size, and Clair de Lune is playing.', 'Clair de Lune is playing.'],
    ['Spotify and VS Code are the same size and Simon and Garfunkel are playing.', 'Simon and Garfunkel are playing.'],
    ['You’re listening to Clair de Lune, and both windows are the same size.', 'You’re listening to Clair de Lune.'],
    ['They don’t overlap any more.', ''],
    ['VS Code and Spotify now take up the same space.', ''],
    ['I’ve moved Spotify and VS Code so they’re the same size.', ''],
    ['Spotify’s on the left, VS Code’s on the right, and they’re side by side without overlapping.', ''],
    ['Opened Resume 2026.pdf in Preview.', 'Opened Resume 2026.pdf in Preview.']
  ]) assert.equal(withoutWindows(say, run), kept, say);
  assert.equal(withoutWindows('Both are the same size, and it’s raining.'), 'It’s raining.');
});

test('"Spotify’s on the left" isn’t about the projector whose remote opens Spotify; the projector and the lights still are', () => {
  const roku = { name: 'Roku', controls: [
    { id: 'app', kind: 'choices', label: 'Open', choices: [{ label: 'Spotify', value: 'spotify' }, { label: 'Hulu', value: 'hulu' }], words: [{ say: 'open {value} on the projector' }] },
    { id: 'pause', kind: 'button', label: 'Pause', words: [{ say: 'pause the projector' }] },
    { id: 'home', kind: 'button', label: 'Home', words: [{ say: 'projector home' }] }
  ] };
  for (const control of roku.controls) if (control.kind === 'button') control.choices = [];
  const said = 'Spotify should now be on the left and the VS Code window on the right.';
  assert.equal(namesThing(said, [roku], { itself: true }), false);
  assert.equal(namesThing('The projector is paused.', [roku], { itself: true }), true);
});

test('done is said in a few words: no scripts, no lights he didn’t touch, no asking them to look', () => {
  const asked = 'Can you put Spotify on the left side and VS Code on the right?';
  assert.equal(briefly('Spotify should now be on the left and VS Code on the right. I couldn’t see the screen myself to confirm, so take a quick look and tell me if one came out wrong.', { asked }), 'Spotify should now be on the left and VS Code on the right.');
  assert.equal(briefly('The windows are side by side. Nothing of yours on the lights or projector was touched.', { asked }), 'The windows are side by side.');
  assert.equal(briefly('Relax is playing. Anything else you’d like while it plays?', { asked: 'play my Relax playlist' }), 'Relax is playing.');
  // The last sentence left is never taken, an answer never cut, and a script's own report left alone.
  assert.equal(briefly('Anything else?', { asked }), 'Anything else?');
  const answer = 'It’s at 3 PM. Let me know if you want a reminder.';
  assert.equal(briefly(answer, { asked: 'when is my meeting?' }), answer);
  assert.equal(briefly('Lights off. The goodnight script left the fan on.', { asked: 'goodnight', scripts: true }), 'Lights off. The goodnight script left the fan on.');
  // It really couldn't be seen to be done: that stays, unless it's said as unsure already.
  const unsure = 'It’s sent. I couldn’t see it go through.';
  assert.equal(briefly(unsure, { asked: 'send the form', unseen: true }), unsure);
  assert.equal(briefly('Version 2.0 is on. Node.js too.', { asked }), 'Version 2.0 is on. Node.js too.');
  assert.match(outcomeText({ ok: true, text: 'I think it’s done, but I couldn’t see it happen.' }).text, /should be done, in one short sentence/);
});

test('nothing that says how it went, or asks something of its own, is taken for filler', () => {
  const kept = (line, asked = 'put it on the calendar', more = {}) => assert.equal(briefly(line, { asked, ...more }), line);
  kept('I’ve emailed Dr. Patel about Friday. The file’s attached.');
  kept('Let me know if Sam should be on it too. It’s at 3.');
  kept('It’s on for Friday. Let me know whether Sam should be invited.');
  kept('It’s on for Friday. I couldn’t find Sam’s address to check it.');
  kept('I took a look at both. The second one’s newer.');
  kept('It’s renamed. What else is in the folder stayed as it was.');
  kept('The first paragraph’s shorter now. I didn’t touch the second paragraph.', 'shorten the first paragraph');
  kept('The deploy script’s fixed. It’s not been run yet.', 'fix my deploy script');
  // A title isn't where a sentence ends, on the way to one that's dropped.
  assert.equal(briefly('I’ve emailed Dr. Patel. Anything else?', { asked: 'email Dr. Patel' }), 'I’ve emailed Dr. Patel.');
  for (const filler of ['None of your scripts were needed for that.', 'I didn’t run any scripts.', 'Your lights are untouched.', 'Is there anything else you need?', 'I can’t see your screen to confirm.', 'Let me know if anything looks off.', 'So take a quick look.']) assert.equal(briefly(`They’re side by side. ${filler}`, { asked: 'put Spotify on the left' }), 'They’re side by side.', filler);
  // What's left for them to do, or to answer, said after what he couldn't do himself.
  kept('1Password is open. I can’t use Touch ID myself, so press it.', 'open 1Password');
  kept('It’s in your cart and checkout’s up. I can’t confirm the order myself, so press Place your order.', 'order the red jacket');
  kept('It’s all filled in. I can’t check the robot box myself, so tick it and press Submit.', 'fill in the form');
  kept('The sign-in page is up. I can’t verify it’s you myself, so enter the code they text you.', 'open my bank');
  kept('There’s a table for two at 7:30. Let me know if that time’s right and I’ll book it.', 'book dinner for tonight');
  kept('The text to Sam is on your iPhone. Take a look and tap Send when it’s good.', 'text Sam I’m late');
  kept('It’s written, not sent. Anything else you want in it before I send it?', 'write to Dr. Patel');
  kept('There are two Sams, so I opened Sam Lee’s. Let me know if that’s not the right one.', 'open my chat with Sam');
  kept('The note says: Hi Sam, here’s the doc. Take a look when you get a chance. Thanks, Krish.', 'open my note to Sam');
  // An answer that comes with something done.
  kept('Gmail’s open. I couldn’t see anything from your professor on the screen.', 'open Gmail and see if my professor emailed me back');
  kept('Spotify’s open. I can’t see a song playing on the screen right now.', 'open Spotify and tell me what’s playing');
  // Lines stay lines.
  assert.equal(briefly('Here’s what’s on it:\n- Essay, Friday.\n- Quiz, Sunday.\nAnything else?', { asked: 'open my list' }), 'Here’s what’s on it:\n- Essay, Friday.\n- Quiz, Sunday.');
  // "Check that and fix it" asks for it to be fixed, not for an answer.
  for (const asked of ['check that and fix it', 'have Spotify take the left half', 'look, they’re still overlapping, fix it']) assert.equal(briefly('They’re each half now. I haven’t checked the screen myself, so take a quick look and let me know if anything’s off.', { asked }), 'They’re each half now.', asked);
  assert.match(outcomeText({ ok: true, text: 'I sent it, but I can’t see whether it went.' }).text, /naming what the report says it couldn’t see/);
});

