// His iPhone app's word to his page (desktop/native/jester-phone/Phone/page.js), the user's phone redesign,
// 2026-12-07: `jesterPhone` says whether the phone has a Dynamic Island and its room at the edges, makes a tap felt,
// asks iOS about notifications and gets Apple's token, and tells the page of a notification come while he's in front
// or tapped. Run as WebKit runs it, before the page's own scripts, with the app's answers faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE = fs.readFileSync(path.join(here, '../desktop/native/jester-phone/Phone/page.js'), 'utf8');
const APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 JesterPhone/0.1.0';
const TOKEN = 'ab'.repeat(32);
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** His page in the app. `native`: what Browser.swift puts before page.js. `answers`: the app's, per question. */
function page({ native, answers = {}, app = true, root = true } = {}) {
  const asked = [];
  const listeners = new Map();
  const classes = new Set();
  const documentListeners = [];
  const context = {
    console,
    queueMicrotask,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    TypeError,
    navigator: { userAgent: APP, standalone: false, permissions: { query: async () => ({ state: 'prompt' }) }, geolocation: {} },
    addEventListener: (event, fn) => listeners.set(event, [...(listeners.get(event) || []), fn]),
    removeEventListener: (event, fn) => listeners.set(event, (listeners.get(event) || []).filter((had) => had !== fn)),
    document: {
      documentElement: root ? { dataset: {}, classList: { add: (name) => classes.add(name), toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) } } : null,
      addEventListener: (event, fn) => documentListeners.push({ event, fn })
    },
    ...(app
      ? {
          webkit: {
            messageHandlers: {
              jester: {
                postMessage(message) {
                  asked.push(JSON.parse(JSON.stringify(message)));
                  const answer = answers[message.t];
                  return typeof answer === 'function' ? answer(message) : Promise.resolve(answer);
                }
              }
            }
          }
        }
      : {})
  };
  context.globalThis = context;
  if (native) context.jesterPhoneNative = native;
  vm.runInNewContext(PAGE, context);
  return {
    context,
    asked,
    classes,
    documentListeners,
    /** The app tells the page something, as Browser.swift's callAsyncJavaScript does. */
    dispatch: (event, detail) => (listeners.get(event) || []).forEach((fn) => fn({ type: event, detail })),
    get phone() {
      return context.jesterPhone;
    }
  };
}

test('outside his app there’s no jesterPhone, and nothing’s marked', () => {
  const browser = page({ app: false });
  assert.equal(browser.phone, undefined);
  assert.equal(browser.classes.size, 0);
});

test('a phone with a Dynamic Island: said so, its room at the edges given, and the page marked as early as it can be', () => {
  const app = page({ native: { version: '0.2.0', island: true, insets: { top: 62, bottom: 34 } } });
  assert.equal(app.phone.version, '0.2.0');
  assert.equal(app.phone.island, true);
  assert.deepEqual({ ...app.phone.insets }, { top: 62, bottom: 34 });
  assert.deepEqual([...app.classes].sort(), ['has-island', 'phone-app']);
  assert.equal(app.context.jesterPhoneNative, undefined, 'the app’s note to page.js is gone once read');
});

test('a notch phone: no island; with nothing from the app, the version from the user agent and the island from the inset', () => {
  const notch = page({ native: { island: false, insets: { top: 47, bottom: 34 } } });
  assert.equal(notch.phone.island, false);
  assert.deepEqual([...notch.classes], ['phone-app']);
  const bare = page();
  assert.equal(bare.phone.version, '0.1.0');
  assert.equal(bare.phone.island, false);
  assert.deepEqual({ ...bare.phone.insets }, { top: 0, bottom: 0 });
  const guessed = page({ native: { insets: { top: 59, bottom: 34 } } });
  assert.equal(guessed.phone.island, true, 'a top of 51 or more is an island');
});

test('no document element yet: marked when the document’s ready', () => {
  const early = page({ root: false, native: { island: true, insets: { top: 59 } } });
  assert.equal(early.documentListeners[0]?.event, 'DOMContentLoaded');
});

test('the app says its room changed: the insets follow, and the island with them', () => {
  const app = page({ native: { island: true, insets: { top: 59, bottom: 34 } } });
  app.dispatch('jester-phone-insets', { top: 0, bottom: 21, island: false });
  assert.deepEqual({ ...app.phone.insets }, { top: 0, bottom: 21 });
  assert.equal(app.phone.island, false);
  assert.equal(app.classes.has('has-island'), false);
});

test('a tap felt: only the styles iOS has, and a failing app never troubles the page', async () => {
  const app = page({ answers: { haptic: () => Promise.reject(new Error('gone')) } });
  for (const style of ['light', 'medium', 'heavy', 'soft', 'rigid', 'success', 'warning', 'error', 'selection']) app.phone.haptic(style);
  app.phone.haptic('explode');
  app.phone.haptic();
  await settle();
  assert.equal(app.asked.length, 9);
  assert.deepEqual(app.asked[0], { t: 'haptic', style: 'light' });
  assert.deepEqual(app.asked.at(-1), { t: 'haptic', style: 'selection' });
});

test('notifications: what iOS says, in the page’s shape, and enable asks the app to ask iOS', async () => {
  const app = page({
    answers: {
      'push-state': { status: 'notDetermined', env: 'development', bundle: 'com.krishchavan.jester.iphone' },
      'push-enable': { status: 'authorized', token: TOKEN.toUpperCase(), env: 'production', bundle: 'com.krishchavan.jester.iphone' }
    }
  });
  assert.deepEqual({ ...(await app.phone.push.state()) }, { status: 'notDetermined', env: 'development', bundle: 'com.krishchavan.jester.iphone' });
  assert.deepEqual({ ...(await app.phone.push.enable()) }, { status: 'authorized', token: TOKEN, env: 'production', bundle: 'com.krishchavan.jester.iphone' });
  assert.deepEqual(app.asked, [{ t: 'push-state' }, { t: 'push-enable' }]);
  const odd = page({ answers: { 'push-state': { status: 'weird', token: 'not-hex', env: 'moon' } } });
  assert.deepEqual({ ...(await odd.phone.push.state()) }, { status: 'notDetermined', env: 'development', bundle: '' });
});

test('a notification while he’s in front reaches the page’s listeners, who can stop listening', () => {
  const app = page();
  const heard = [];
  const stop = app.phone.onPush((told) => heard.push(told));
  app.dispatch('jester-push', { title: 'Jester', body: 'Tea’s ready.', tag: 'reply' });
  stop();
  app.dispatch('jester-push', { title: 'Jester', body: 'Again', tag: '' });
  assert.deepEqual(heard, [{ title: 'Jester', body: 'Tea’s ready.', tag: 'reply' }]);
  assert.equal(typeof app.phone.onPush('not a function'), 'function');
});

test('a notification tapped as the app opened is kept for the page that listens a moment later, once', async () => {
  const app = page();
  app.dispatch('jester-push-open', { title: 'Jester', body: 'Done.', tag: 'reply' });
  const opened = [];
  app.phone.onOpen((told) => opened.push(told));
  await settle();
  assert.deepEqual(opened, [{ title: 'Jester', body: 'Done.', tag: 'reply' }]);
  const late = [];
  app.phone.onOpen((told) => late.push(told));
  await settle();
  assert.deepEqual(late, [], 'told once');
  app.dispatch('jester-push-open', { title: 'Timer', body: 'Up.', tag: 'timer' });
  assert.equal(opened.length, 2);
  assert.equal(late.length, 1);
});

test('his voice: what the app said of it as the page opened, then what it tells; make and warm ask the app', async () => {
  const WAV = Buffer.from('RIFF').toString('base64');
  const app = page({ native: { voice: { ready: false, fetched: true } }, answers: { 'voice-make': { bytes: WAV, seconds: 0.8, tookMs: 120 }, 'voice-warm': true } });
  assert.equal(app.phone.voice.ready, false);
  assert.equal(app.phone.voice.fetched, true);
  app.dispatch('jester-voice', { ready: true, fetched: true });
  assert.equal(app.phone.voice.ready, true);
  assert.deepEqual(JSON.parse(JSON.stringify(await app.phone.voice.make({ text: 'Hi.', voice: 'george' }))), { bytes: WAV, type: 'audio/wav', seconds: 0.8 });
  assert.deepEqual(JSON.parse(JSON.stringify(app.asked.at(-1))), { t: 'voice-make', text: 'Hi.', voice: 'george', tight: false, speed: 1 });
  // Nothing made (not loaded yet): null, and the page says so to his server.
  const empty = page({ answers: { 'voice-make': null } });
  assert.equal(await empty.phone.voice.make({ text: 'Hi.' }), null);
  await app.phone.voice.warm('emma');
  assert.deepEqual(JSON.parse(JSON.stringify(app.asked.at(-1))), { t: 'voice-warm', voice: 'emma' });
});
