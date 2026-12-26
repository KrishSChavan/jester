// The Mac's small viewer (viewer.js), with windows and a screen that are only pretended. Its real page, playing a real
// YouTube video (played, paused, turned down, made bigger, closed), was run in a hidden Electron on 2026-12-25.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';

const windows = [];
class Window extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.bounds = { x: options.x || 0, y: options.y || 0, width: options.width, height: options.height };
    this.visible = false;
    this.gone = false;
    this.sent = [];
    this.webContents = Object.assign(new EventEmitter(), { isDestroyed: () => this.gone, send: (_channel, message) => this.sent.push(message), setWindowOpenHandler: (handler) => (this.popup = handler) });
    windows.push(this);
  }
  setAlwaysOnTop(_on, level) { this.level = level; }
  setVisibleOnAllWorkspaces() {}
  setBounds(bounds) { this.bounds = { ...bounds }; }
  getBounds() { return { ...this.bounds }; }
  loadURL(url) { this.url = url; return globalThis.jesterViewerFixture.load; }
  isDestroyed() { return this.gone; }
  isVisible() { return this.visible; }
  showInactive() { this.visible = true; }
  destroy() { this.gone = true; this.visible = false; }
}
const AREA = { x: 0, y: 34, width: 1512, height: 886 };
const screen = { getDisplayNearestPoint: () => ({ workArea: AREA }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) };
globalThis.jesterViewerFixture = { Window, screen, load: Promise.resolve() };
const electron = `data:text/javascript,
export const BrowserWindow=globalThis.jesterViewerFixture.Window,screen=globalThis.jesterViewerFixture.screen;
export const app={},ipcMain={},webContents={getAllWebContents:()=>[]};`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createViewer, installPlayerReferrer, viewerPlace, viewerSize } = await import('../desktop/src/main/viewer.js');

const CARD = { kind: 'gallery', id: 'g-abc123', of: 'videos', query: 'tie a tie', items: [{ n: 1 }, { n: 2 }] };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function rig(more = {}) {
  windows.length = 0;
  const did = [];
  const viewer = createViewer({ openExternal: (url) => did.push(url), onOpened: ({ id, n }) => did.push(`opened ${id} ${n}`), onClosed: ({ id }) => did.push(`closed ${id}`), askMs: 40, ...more });
  const win = () => windows.at(-1);
  /** Its page does the last thing it was asked. */
  const page = async (look, reply) => {
    await settle();
    if (look) viewer.message({ op: 'look', ...look });
    viewer.message({ op: 'did', ask: win().sent.at(-1).ask, ...reply });
  };
  return { viewer, did, win, page };
}

test('opening one brings it up over the pill without taking focus, and is done once its page says so', async () => {
  const { viewer, win, page } = rig();
  viewer.anchor({ x: 800, y: 893, width: 88, height: 34 });
  viewer.anchor(null);
  const asked = viewer.ask({ op: 'open', card: CARD, n: 2 });
  assert.equal(win().visible, false, 'not before there’s something on it');
  await page({ mode: 'play', around: 84 }, { ok: true, n: 2 });
  assert.deepEqual(await asked, { ok: true });
  assert.equal(viewer.visible, true);
  assert.equal(viewer.owns(win().webContents), true);
  assert.equal(win().options.focusable, false);
  assert.equal(win().level, 'floating', 'under the assistant’s question and the pill');
  assert.deepEqual(win().bounds, { width: 640, height: 444, x: 756 - 320, y: 920 - 208 - 444 }, 'over where the pill last was, clear of the question’s place');
  const sent = win().sent.at(-1);
  assert.equal(sent.type, 'jester/gallery');
  assert.deepEqual([sent.op, sent.n, sent.card.id], ['open', 2, CARD.id]);
});

test('nothing up: only showing and opening bring it, and anything else isn’t done', async () => {
  const { viewer } = rig();
  for (const op of ['play', 'pause', 'next', 'back', 'bigger', 'close']) assert.deepEqual(await viewer.ask({ op, card: CARD }), { ok: false });
  assert.equal(windows.length, 0);
});

test('a page that never does it is a no, and a window that never came up doesn’t come up later', async () => {
  const { viewer, win } = rig();
  assert.deepEqual(await viewer.ask({ op: 'open', card: CARD, n: 1 }), { ok: false });
  assert.equal(win().gone, true);
  const failed = rig();
  const asked = failed.viewer.ask({ op: 'open', card: CARD, n: 1 });
  await failed.page({ mode: 'play', around: 84 }, { ok: false, text: 'YouTube won’t let that one play here.' });
  assert.deepEqual(await asked, { ok: false, text: 'YouTube won’t let that one play here.' });
  assert.equal(failed.viewer.visible, true, 'up, it has the link to where it does play');
});

test('closed while it was still coming up, it isn’t left, and what was asked is a no at once', async () => {
  const { viewer, win } = rig({ askMs: 60_000 });
  const asked = viewer.ask({ op: 'show', card: CARD });
  viewer.hide();
  assert.deepEqual(await asked, { ok: false });
  assert.equal(win().gone, true);
  assert.deepEqual(viewer.windows(), []);
});

test('what the user does by hand is told; closing it when asked isn’t', async () => {
  const { viewer, did, win, page } = rig();
  const show = async () => {
    const asked = viewer.ask({ op: 'show', card: CARD });
    await page({ mode: 'grid', around: 300 }, { ok: true });
    await asked;
  };
  await show();
  viewer.message({ op: 'opened', id: CARD.id, n: 2 });
  viewer.message({ op: 'opened', id: 'g-another', n: 2 });
  viewer.message({ op: 'opened', id: CARD.id, n: 9 });
  viewer.message({ op: 'shut' });
  assert.equal(win().gone, true, 'gone, so nothing plays on out of sight');
  assert.deepEqual(did.splice(0), [`opened ${CARD.id} 2`, `closed ${CARD.id}`]);
  await show();
  assert.deepEqual(await viewer.ask({ op: 'close' }), { ok: true });
  assert.equal(win().gone, true);
  assert.deepEqual(did, []);
});

test('dragged, it stays where it was put as it changes size', async () => {
  const { viewer, win, page } = rig();
  const asked = viewer.ask({ op: 'open', card: CARD, n: 1 });
  await page({ mode: 'play', around: 84 }, { ok: true });
  await asked;
  win().bounds.x = 40;
  win().bounds.y = 100;
  viewer.message({ op: 'look', mode: 'grid', around: 300 });
  assert.deepEqual(win().bounds, { width: 460, height: 300, x: 130, y: 244 }, 'the same middle, and the same bottom edge');
  viewer.message({ op: 'look', mode: 'play', around: 84 });
  assert.deepEqual(win().bounds, { width: 640, height: 444, x: 40, y: 100 });
});

test('turned down while he talks, and still so for one opened meanwhile', async () => {
  const { viewer, win } = rig();
  viewer.duck(true);
  void viewer.ask({ op: 'open', card: CARD, n: 1 });
  await settle();
  assert.deepEqual(win().sent.map(({ op, on }) => [op, on]), [['duck', true], ['open', undefined]]);
  viewer.duck(false);
  assert.equal(win().sent.at(-1).on, false);
});

test('a link in it, or the player’s own, opens in the browser', () => {
  const { viewer, did, win } = rig();
  void viewer.ask({ op: 'show', card: CARD });
  assert.deepEqual(win().popup({ url: 'https://www.youtube.com/watch?v=x' }), { action: 'deny' });
  assert.deepEqual(win().popup({ url: 'file:///etc/passwd' }), { action: 'deny' });
  assert.deepEqual(did, ['https://www.youtube.com/watch?v=x']);
});

test('every size of it is whole on the screen, at 16:9 and clear of the pill and the question', () => {
  for (const area of [AREA, { x: -1280, y: 25, width: 1280, height: 700 }, { x: 0, y: 0, width: 3440, height: 1400 }]) {
    for (const mode of ['grid', 'play', 'big']) {
      const size = viewerSize({ mode, around: mode === 'grid' ? 2000 : 84 }, area);
      const at = viewerPlace(size, area, { x: area.x + 20, y: 0, width: 88 });
      assert.ok(at.x >= area.x && at.x + at.width <= area.x + area.width && at.y >= area.y, `${mode} on ${area.width}`);
      assert.ok(at.y + at.height <= area.y + area.height - 196, `${mode} on ${area.width} is above the question`);
      if (mode !== 'grid') assert.ok(Math.abs((size.width * 9) / 16 - (size.height - 84)) <= 1);
    }
  }
  assert.equal(viewerSize({ mode: 'big', around: 84 }, { x: 0, y: 0, width: 1600, height: 1400 }).width, 1120, '70% of the screen');
});

test('a player asked for with no Referer gets one, and one that’s there is kept', () => {
  let ask;
  installPlayerReferrer({ webRequest: { onBeforeSendHeaders: (filter, handler) => (ask = { filter, handler }) } });
  assert.ok(ask.filter.urls.includes('https://www.youtube-nocookie.com/embed/*'));
  const sent = (requestHeaders) => {
    let out;
    ask.handler({ requestHeaders }, (reply) => (out = reply.requestHeaders));
    return out;
  };
  assert.deepEqual(sent({ Accept: '*/*' }), { Accept: '*/*', Referer: 'https://jester.app/' });
  assert.deepEqual(sent({ referer: 'https://mine.example/' }), { referer: 'https://mine.example/' });
});
