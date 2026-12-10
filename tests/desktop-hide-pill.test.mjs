import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';

// The × beside the pill (stop-button.js), with windows and a pointer that are only pretended.
const windows = [];
class Window extends EventEmitter {
  constructor(options) {
    super();
    this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
    this.visible = false;
    this.gone = false;
    this.sent = [];
    this.webContents = Object.assign(new EventEmitter(), { isDestroyed: () => this.gone, getURL: () => this.url || '', send: (_channel, message) => this.sent.push(message) });
    windows.push(this);
  }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  setBounds(bounds) { this.bounds = bounds; }
  loadURL(url) { this.url = url; }
  isDestroyed() { return this.gone; }
  showInactive() { this.visible = true; }
  hide() { this.visible = false; }
  destroy() { this.gone = true; this.visible = false; }
}
const screen = { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 34, width: 1512, height: 900 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) };
globalThis.jesterHideFixture = { Window, screen, windows };
const electron = `data:text/javascript,
export const BrowserWindow=globalThis.jesterHideFixture.Window,screen=globalThis.jesterHideFixture.screen;
export const app={},ipcMain={},webContents={getAllWebContents:()=>globalThis.jesterHideFixture.windows.map(w=>w.webContents)};`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createStopButton } = await import('../desktop/src/main/stop-button.js');

const PILL = { x: 773, y: 893, width: 34, height: 34 };
const ON = { x: 760, y: 893 };
const OFF = { x: 300, y: 300 };

function rig() {
  windows.length = 0;
  const did = [];
  let at = OFF;
  let time = 1000;
  const button = createStopButton({ onStop: () => did.push('stop'), onHide: () => did.push('hide'), pointer: () => at, now: () => time });
  const loaded = () => windows.at(-1).webContents.emit('did-finish-load');
  return { button, did, loaded, point: (next) => (at = next), pass: (ms) => (time += ms), win: () => windows.at(-1) };
}

test('the × is made only once the pointer is on a pill that’s up, and leaves a moment after the pointer does', () => {
  const j = rig();
  j.button.look();
  assert.equal(windows.length, 0, 'no pill, no ×');
  j.button.anchor(PILL);
  j.button.look();
  assert.equal(windows.length, 0, 'the pointer is elsewhere');
  j.point(ON);
  j.button.look();
  j.loaded();
  assert.equal(j.win().visible, true);
  assert.deepEqual(j.win().bounds, { width: 30, height: 30, x: 777, y: 878 });
  j.point(OFF);
  j.button.look();
  j.pass(300);
  j.button.look();
  assert.equal(j.win().visible, true, 'not yet: the pointer may be on its way to it');
  j.pass(400);
  j.button.look();
  assert.equal(j.win().visible, false);
  j.point(ON);
  j.button.look();
  assert.equal(j.win().visible, true, 'the same window, shown again');
  assert.equal(windows.length, 1);
  j.button.anchor(null);
  assert.equal(j.win().gone, true, 'the pill gone, so is the ×');
});

test('with no task at work a click on the × hides the pill', () => {
  const j = rig();
  j.button.anchor(PILL);
  j.point(ON);
  j.button.look();
  j.loaded();
  j.button.clicked('x');
  assert.deepEqual(j.did, ['hide']);
  assert.equal(j.win().gone, true);
  j.button.clicked('x');
  assert.deepEqual(j.did, ['hide'], 'a click after it went is too late');
});

test('while a task works the × offers Hide or Stop task, and takes the offer back if the pointer wanders off', () => {
  for (const [choice, done] of [['hide', 'hide'], ['stop', 'stop']]) {
    const j = rig();
    j.button.show();
    j.button.anchor(PILL);
    j.point(ON);
    j.button.look();
    j.loaded();
    j.button.clicked('x');
    assert.deepEqual(j.did, [], 'asked first');
    assert.equal(j.win().bounds.width, 172);
    assert.deepEqual(j.win().sent.at(-1), { type: 'jester/stop-asking', asking: true });
    j.button.clicked(choice);
    assert.deepEqual(j.did, [done]);
  }
  const j = rig();
  j.button.show();
  j.button.anchor(PILL);
  j.point(ON);
  j.button.look();
  j.loaded();
  j.button.clicked('x');
  j.point(OFF);
  j.button.look();
  j.pass(2000);
  j.button.look();
  assert.equal(j.win().visible, true, 'its choices wait longer than the × alone');
  j.pass(1500);
  j.button.look();
  assert.equal(j.win().visible, false);
  assert.deepEqual(j.win().sent.at(-1), { type: 'jester/stop-asking', asking: false });
  assert.deepEqual(j.did, []);
  j.button.anchor(null);
});

test('a task that ends while its choices are up leaves the × as it is with none', () => {
  const j = rig();
  j.button.show();
  j.button.anchor(PILL);
  j.point(ON);
  j.button.look();
  j.loaded();
  j.button.clicked('x');
  j.button.hide();
  assert.deepEqual(j.win().sent.at(-1), { type: 'jester/stop-asking', asking: false });
  j.button.clicked('x');
  assert.deepEqual(j.did, ['hide']);
  j.button.anchor(null);
});

test('with an onOrb, the pill itself is clicked through a window over it, made and shown with the ×', () => {
  windows.length = 0;
  const did = [];
  let at = OFF;
  const button = createStopButton({ onStop: () => did.push('stop'), onHide: () => did.push('hide'), onOrb: () => did.push('orb'), pointer: () => at, now: () => 1000 });
  button.anchor(PILL);
  button.look();
  assert.equal(windows.length, 0, 'not until the pointer’s on it');
  at = ON;
  button.look();
  assert.equal(windows.length, 2, 'one over the pill, and the ×');
  const [bead, x] = windows;
  assert.equal(bead.url, 'jester://app/overlay/bead.html');
  assert.equal(x.url, 'jester://app/overlay/stop.html');
  for (const win of windows) win.webContents.emit('did-finish-load');
  // Exactly over the pill: back from its right end by its width, level with its middle.
  assert.deepEqual(bead.bounds, { x: 739, y: 876, width: 34, height: 34 });
  assert.equal(bead.visible, true);
  button.clicked('orb');
  assert.deepEqual(did, ['orb']);
  assert.equal(bead.gone, false, 'the pill and its windows stay where they are');
  // The pill moves or grows: so does the window over it.
  button.anchor({ ...PILL, x: 800, width: 120 });
  assert.deepEqual(bead.bounds, { x: 680, y: 876, width: 120, height: 34 });
  // The pointer leaves: both go a moment later; a click after that is too late.
  at = OFF;
  button.look();
  button.anchor(null);
  assert.equal(bead.gone, true);
  button.clicked('orb');
  assert.deepEqual(did, ['orb']);
});

test('without an onOrb, only the × is made, as before', () => {
  const j = rig();
  j.button.anchor(PILL);
  j.point(ON);
  j.button.look();
  assert.equal(windows.length, 1);
  j.button.clicked('orb');
  assert.deepEqual(j.did, []);
  j.button.anchor(null);
});

// The pill is the size of its words, which change as he works (the user, 2026-12-10). While the × is up the pointer is
// on its way to it: the pill is told, and gets no smaller until it's told the pointer's gone (overlay.js fitPill).
test('the pill is told when the pointer comes to it and when it goes, once each', () => {
  windows.length = 0;
  const aims = [];
  let at = OFF;
  let time = 1000;
  const button = createStopButton({ onStop: () => undefined, onHide: () => undefined, onAim: (on) => aims.push(on), pointer: () => at, now: () => time });
  button.anchor(PILL);
  button.look();
  assert.deepEqual(aims, [], 'the pointer is elsewhere');
  at = ON;
  button.look();
  button.look();
  assert.deepEqual(aims, [true], 'come, and said once however often it’s looked for');
  // The pill changes size under the pointer: still aimed at, nothing new to say.
  button.anchor({ ...PILL, x: 800, width: 120 });
  assert.deepEqual(aims, [true]);
  at = OFF;
  button.look();
  assert.deepEqual(aims, [true], 'not yet: the × waits a moment for a pointer on its way to it');
  time += 700;
  button.look();
  assert.deepEqual(aims, [true, false], 'gone with the ×');
  button.look();
  assert.deepEqual(aims, [true, false]);
  button.anchor(null);
  assert.deepEqual(aims, [true, false], 'the pill going says nothing more: nobody was aiming');
});

test('a pill that goes, or is hidden or stopped with its ×, is no longer aimed at', () => {
  for (const end of ['gone', 'x', 'stop']) {
    windows.length = 0;
    const aims = [];
    const button = createStopButton({ onStop: () => undefined, onHide: () => undefined, onAim: (on) => aims.push(on), pointer: () => ON, now: () => 1000 });
    if (end === 'stop') button.show();
    button.anchor(PILL);
    button.look();
    windows.at(-1).webContents.emit('did-finish-load');
    assert.deepEqual(aims, [true]);
    if (end === 'gone') button.anchor(null);
    else {
      button.clicked('x');
      if (end === 'stop') button.clicked('stop');
    }
    assert.deepEqual(aims, [true, false], end);
  }
});
