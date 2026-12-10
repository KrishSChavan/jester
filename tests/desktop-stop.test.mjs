import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { besidePill, nearPill, PILL_GAP, PILL_NEAR, pillEnd, pillSizeFor } from '../desktop/src/main/pill-math.js';

const AREA = { x: 0, y: 34, width: 1512, height: 900 };
const BUTTON = { width: 30, height: 30 };
const CHOICE = { width: 172, height: 34 };

test('the × sits just past the pill’s end, level with it', () => {
  assert.deepEqual(besidePill({ x: 890, y: 880 }, BUTTON, AREA), { width: 30, height: 30, x: 890 + PILL_GAP, y: 865 });
  assert.deepEqual(besidePill({ x: 890, y: 880 }, CHOICE, AREA), { width: 172, height: 34, x: 890 + PILL_GAP, y: 863 });
});

test('on a small screen its choices stay inside the usable area', () => {
  const small = { x: 0, y: 0, width: 1024, height: 700 };
  assert.equal(besidePill({ x: 900, y: 680 }, CHOICE, small).x, 1024 - 172);
  const left = { x: -1440, y: 0, width: 1440, height: 900 };
  assert.equal(besidePill({ x: -600, y: 800 }, BUTTON, left).x, -600 + PILL_GAP);
  assert.equal(besidePill({ x: -2000, y: 800 }, BUTTON, left).x, -1440);
});

// The user, 2026-12-10: "the pill should adjust to the text in it not just stay one size throughout". Until then it
// only ever grew during a task: after one long step, a short one (and his orb alone) sat in a pill 500 px wide.
test('the pill is the size of what’s in it, wider or narrower than it was', () => {
  const was = { width: 516, height: 34 };
  assert.deepEqual(pillSizeFor({ width: 285.6, height: 34 }, was), { width: 286, height: 34 }, 'a short step after a long one');
  assert.deepEqual(pillSizeFor({ width: 34, height: 34 }, was), { width: 34, height: 34 }, 'his orb alone');
  assert.deepEqual(pillSizeFor({ width: 379.2, height: 70 }, { width: 34, height: 34 }), { width: 380, height: 70 }, 'three lines of an answer');
  assert.deepEqual(pillSizeFor({ width: 201.9, height: 34 }), { width: 202, height: 34 }, 'coming up, with no size yet');
});

test('its size is whole pixels and an even width, and a hair over a pixel is that pixel', () => {
  // Centred by half its width: an odd one would put its words on half a pixel.
  assert.equal(pillSizeFor({ width: 74.9, height: 34 }).width, 76);
  assert.equal(pillSizeFor({ width: 75, height: 34 }).width, 76);
  assert.equal(pillSizeFor({ width: 76, height: 34 }).width, 76);
  // Measured through its slide into place, 34 comes back a hair over: not 35, which made it a pixel taller for a moment.
  assert.deepEqual(pillSizeFor({ width: 34.00000000000003, height: 34.00000000000003 }), { width: 34, height: 34 });
  assert.equal(pillSizeFor({ width: 100, height: 34.2 }).height, 35);
});

test('with the pointer at it the pill gets no smaller, so the × stays under a click on its way there; it still grows', () => {
  const was = { width: 436, height: 34 };
  assert.deepEqual(pillSizeFor({ width: 285.6, height: 34 }, was, true), was, 'a shorter step');
  assert.deepEqual(pillSizeFor({ width: 34, height: 34 }, was, true), was, 'his orb alone');
  assert.deepEqual(pillSizeFor({ width: 491.3, height: 50 }, was, true), { width: 492, height: 50 }, 'more words: none is cut to keep it still');
  assert.deepEqual(pillSizeFor({ width: 300, height: 50 }, was, true), { width: 436, height: 50 }, 'narrower but taller: each as big as either');
  // Only a pill that's up is held: one coming up as the pointer waits is its own size.
  assert.deepEqual(pillSizeFor({ width: 34, height: 34 }, null, true), { width: 34, height: 34 });
  // The pointer gone, it fits its words again.
  assert.deepEqual(pillSizeFor({ width: 285.6, height: 34 }, was, false), { width: 286, height: 34 });
});

test('where the pill ends is told from the size it’s on its way to: its right end, at its middle', () => {
  // Centred on the display's middle and standing 24 px off its foot, as overlay.css has it.
  assert.deepEqual(pillEnd({ left: 550, bottom: 276 }, { width: 34, height: 34 }), { x: 567, y: 259, width: 34, height: 34 });
  assert.deepEqual(pillEnd({ left: 550, bottom: 276 }, { width: 380, height: 70 }), { x: 740, y: 241, width: 380, height: 70 });
  // The × goes beside exactly that.
  const end = pillEnd({ left: 756, bottom: 910 }, { width: 286, height: 34 });
  assert.deepEqual(besidePill(end, BUTTON, AREA), { width: 30, height: 30, x: 756 + 143 + PILL_GAP, y: 893 - 15 });
});

test('the × comes for a pointer on the pill, on the × itself or just outside either, and for nothing further off', () => {
  // A bead with only his orb in it: 34 px round, its right end at 773.
  const pill = { x: 773, y: 893, width: 34, height: 34 };
  const beside = besidePill(pill, BUTTON, AREA);
  for (const [point, near, why] of [
    [{ x: 756, y: 893 }, true, 'on the pill'],
    [{ x: 739 - PILL_NEAR, y: 893 }, true, 'just left of it'],
    [{ x: 739 - PILL_NEAR - 1, y: 893 }, false, 'further left'],
    [{ x: 756, y: 876 - PILL_NEAR - 1 }, false, 'above it'],
    [{ x: beside.x + 15, y: beside.y + 15 }, true, 'on the ×'],
    [{ x: beside.x + 30 + PILL_NEAR, y: 893 }, true, 'just right of the ×'],
    [{ x: beside.x + 30 + PILL_NEAR + 1, y: 893 }, false, 'further right'],
    [{ x: 400, y: 300 }, false, 'the middle of the screen']
  ]) assert.equal(nearPill(point, pill, beside), near, why);
});

// The assistant reaches Electron through chrome-bridge.js; its pages are all these tests need.
const sent = [];
const overlay = { isDestroyed: () => false, getURL: () => 'jester://app/overlay/overlay.html', send: (_channel, message) => sent.push(message) };
const electron = `data:text/javascript,
  export const app = {}, BrowserWindow = {}, ipcMain = {};
  export const webContents = { getAllWebContents: () => globalThis.jesterPages };`;
globalThis.jesterPages = [overlay];
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createAssistant } = await import('../desktop/src/main/assistant.js');

/** A learned task whose screen read waits to be let go. */
function rig() {
  sent.length = 0;
  const busy = [];
  const reads = [];
  const assistant = createAssistant({
    driver: { call: (cmd) => (cmd === 'snapshot' ? new Promise((resolve) => reads.push(resolve)) : Promise.resolve({})) },
    openApp: async () => ({ ok: true, text: '' }),
    activate: async () => undefined,
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true, detail: '' }),
    listen: () => undefined,
    prompt: { show: () => undefined, hide: () => undefined },
    onBusy: (on) => busy.push(on),
    platform: 'darwin'
  });
  const step = { action: { action: 'click' }, app: 'Notes', target: { role: 'button', label: 'Go' } };
  const start = () => assistant.replay({ steps: [step], key: 'go' }, 'go');
  const started = async () => {
    while (!reads.length) await new Promise((resolve) => setTimeout(resolve, 1));
  };
  const finish = () => reads.shift()({ ok: true, snapshot: 1, app: { name: 'Elsewhere', pid: 7 }, window: {}, elements: [] });
  return { assistant, busy, start, started, finish };
}

test('a task says when it begins and ends, for the × to come and go with it', async () => {
  const { assistant, busy, start, started, finish } = rig();
  assert.equal(assistant.running, false);
  const task = start();
  await started();
  assert.deepEqual(busy, [true]);
  assert.equal(assistant.running, true);
  finish();
  await task;
  assert.deepEqual(busy, [true, false]);
  assert.equal(assistant.running, false);
});

test('cancelling a task ends it, says so on the pill, and does nothing with none running', async () => {
  const { assistant, busy, start, started, finish } = rig();
  await assistant.cancel();
  assert.deepEqual(busy, []);
  assert.equal(sent.length, 0);
  const task = start();
  await started();
  const stopping = assistant.cancel();
  assert.equal(sent.at(-1).voice.step, 'Stopping…');
  finish();
  await stopping;
  assert.deepEqual(await task, { ok: false, step: 0, detail: 'cancelled', cancelled: true });
  assert.deepEqual(busy, [true, false]);
});

test('a new task replacing one leaves one task running', async () => {
  const { assistant, busy, start, started, finish } = rig();
  const first = start();
  await started();
  const second = start();
  finish();
  await first;
  await started();
  assert.deepEqual(busy, [true, false, true]);
  assert.equal(assistant.running, true);
  finish();
  await second;
  assert.equal(assistant.running, false);
});

test('asked again, the real assistant shows its question again and listens for the answer; with none waiting, nothing', async () => {
  const shown = [];
  const heard = [];
  const assistant = createAssistant({
    driver: { call: () => Promise.resolve({}) },
    openApp: async () => ({ ok: true, text: '' }),
    activate: async () => undefined,
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true, detail: '' }),
    listen: (label) => heard.push(label),
    prompt: { show: (text) => shown.push(text), hide: () => undefined },
    platform: 'darwin'
  });
  assert.equal(assistant.reask(), false);
  const answer = assistant.confirm('Send the email');
  while (!assistant.asking) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(assistant.reask(), true);
  assert.deepEqual(shown.slice(-1), ['Send the email?']);
  assert.deepEqual(heard, ['Send the email', 'Send the email']);
  assistant.answer(false);
  assert.equal(await answer, false);
});
