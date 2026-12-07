// His iPhone app (desktop/native/jester-phone): what it puts in his page (Phone/page.js), run as WebKit runs it, before
// the page's own scripts, with the app's answers faked. The user, 2026-12-06: his website on the Home Screen asked for
// the microphone again each time it was opened fresh ("not if I close it completly and reopen it, fix that too"). iOS
// keeps no answer for those, so the app lets his pages use the mic itself, and answers where the phone is itself, as
// WebKit in an app asks about a site's location again each time it opens too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE = fs.readFileSync(path.join(here, '../desktop/native/jester-phone/Phone/page.js'), 'utf8');
const SHIM = fs.readFileSync(path.join(here, '../desktop/src/web/shim.js'), 'utf8');
const APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 JesterPhone/0.1.0';
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * His page in the app, with page.js run in it. `answers`: what the app says to each question ({t: reply, or a function
 * of the question giving a promise}). `permissions`: whether WebKit has the Permissions API. `app`: whether the page is
 * in the app at all (outside it, there's no handler). `shim`: his website's own script run after, as his pages do.
 */
function page({ answers = {}, permissions = true, app = true, shim = false } = {}) {
  const asked = [];
  let webkitLocated = 0;
  const navigator = {
    userAgent: APP,
    standalone: false,
    maxTouchPoints: 5,
    geolocation: { getCurrentPosition: () => (webkitLocated += 1) },
    ...(permissions ? { permissions: { query: async (about) => ({ name: about.name, state: 'prompt', fromWebKit: true }) } } : {})
  };
  const handler = {
    postMessage(message) {
      asked.push(message);
      const answer = answers[message.t];
      return typeof answer === 'function' ? answer(message) : Promise.resolve(answer);
    }
  };
  const elements = new Map();
  const sockets = [];
  const element = (tag) => {
    const el = { tag, children: [], style: {}, dataset: {}, setAttribute() {}, addEventListener() {}, append: (...kids) => el.children.push(...kids), focus() {} };
    Object.defineProperty(el, 'id', { set: (id) => ((el._id = id), elements.set(id, el)), get: () => el._id });
    el.remove = () => elements.get(el._id) === el && elements.delete(el._id);
    return el;
  };
  class FakeSocket {
    constructor() {
      this.sent = [];
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
  }
  const store = new Map();
  const context = {
    console,
    queueMicrotask,
    setTimeout,
    clearTimeout,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Object,
    Array,
    Map,
    Set,
    TypeError,
    Uint8Array,
    Float32Array,
    Date,
    btoa,
    crypto: globalThis.crypto,
    isSecureContext: true,
    location: { protocol: 'https:', host: 'jester.example' },
    WebSocket: FakeSocket,
    Audio: class {
      addEventListener() {}
    },
    Event: class {},
    dispatchEvent() {},
    addEventListener() {},
    // WebKit in an app isn't "standalone" to CSS: only navigator.standalone says it's his app.
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: (key) => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) },
    navigator,
    document: {
      visibilityState: 'visible',
      documentElement: { dataset: {} },
      body: { append: () => undefined },
      addEventListener() {},
      getElementById: (id) => elements.get(id) || null,
      createElement: element
    },
    ...(app ? { webkit: { messageHandlers: { jester: handler } } } : {})
  };
  context.globalThis = context;
  vm.runInNewContext(PAGE, context);
  if (shim) vm.runInNewContext(SHIM, context);
  return {
    navigator,
    asked,
    get webkitLocated() {
      return webkitLocated;
    },
    bar: () => elements.get('jester-where') || null,
    socket: () => sockets.at(-1),
    /** His server asks where the phone is; resolves with the page's answer. */
    async whereAsked(fields = {}) {
      await new Promise((resolve) => setImmediate(resolve));
      const id = `where-${Math.random()}`;
      sockets.at(-1).onmessage({ data: JSON.stringify({ t: 'msg', message: { type: 'jester/where-ask', id, timeoutMs: 3000, ...fields } }) });
      for (let tries = 0; tries < 400; tries += 1) {
        await settle(5);
        const told = sockets.at(-1).sent.find((frame) => frame.t === 'msg' && frame.message?.type === 'jester/where-told' && frame.message.id === id);
        if (told) {
          const { type, id: _, ...answer } = told.message;
          return answer;
        }
      }
      return null;
    }
  };
}

/** The phone's position, as Whereabouts.swift answers. */
const PLACE = { ok: true, lat: 40.79, lon: -77.86, accuracy: 35, altitude: null, altitudeAccuracy: null, at: 1765000000000 };

/** getCurrentPosition as a promise of [success value] or [, error]. */
const located = (navigator, options) => new Promise((resolve) => navigator.geolocation.getCurrentPosition((where) => resolve([where]), (error) => resolve([undefined, error]), options));

test('in his app, the page takes itself for his app on the Home Screen', () => {
  assert.equal(page().navigator.standalone, true);
});

test('outside his app (no handler for it), page.js changes nothing', () => {
  const browser = page({ app: false });
  assert.equal(browser.navigator.standalone, false);
  browser.navigator.geolocation.getCurrentPosition();
  assert.equal(browser.webkitLocated, 1, 'WebKit’s own geolocation');
});

test('where the phone is comes from the app, in the shape a browser gives it, never from WebKit', async () => {
  const phone = page({ answers: { where: PLACE } });
  const [where, error] = await located(phone.navigator, { enableHighAccuracy: false, maximumAge: 300000, timeout: 20000 });
  assert.equal(error, undefined);
  assert.equal(where.coords.latitude, 40.79);
  assert.equal(where.coords.longitude, -77.86);
  assert.equal(where.coords.accuracy, 35);
  assert.equal(where.coords.altitude, null);
  assert.equal(where.timestamp, 1765000000000);
  // Made in the page's world: compared as what reaches the app.
  assert.deepEqual(JSON.parse(JSON.stringify(phone.asked)), [{ t: 'where', high: false, maximumAge: 300000 }]);
  assert.equal(phone.webkitLocated, 0);
});

test('refused in the iPhone’s Settings: a browser’s "not allowed" (code 1)', async () => {
  const phone = page({ answers: { where: { ok: false, code: 1, message: 'Location is off for Jester in the iPhone’s Settings.' } } });
  const [, error] = await located(phone.navigator, { timeout: 20000 });
  assert.equal(error.code, 1);
  assert.equal(error.code, error.PERMISSION_DENIED);
  assert.match(error.message, /off for Jester/);
});

test('no answer from the app within the page’s own time: a browser’s timeout (code 3), and a late answer is dropped', async () => {
  let answer;
  const phone = page({ answers: { where: () => new Promise((resolve) => (answer = resolve)) } });
  let calls = 0;
  const result = new Promise((resolve) => phone.navigator.geolocation.getCurrentPosition(() => (calls += 1), (error) => (calls += 1, resolve(error)), { timeout: 15 }));
  const error = await result;
  assert.equal(error.code, 3);
  answer(PLACE);
  await settle();
  assert.equal(calls, 1, 'answered once');
});

test('the app failing to answer at all is "not to be had just now" (code 2)', async () => {
  const phone = page({ answers: { where: () => Promise.reject(new Error('Jester’s app has closed this page.')) } });
  const [, error] = await located(phone.navigator, {});
  assert.equal(error.code, 2);
});

test('the page’s permissions.query: where is the app’s to say; anything else is still WebKit’s', async () => {
  const phone = page({ answers: { 'where-state': 'granted' } });
  assert.equal((await phone.navigator.permissions.query({ name: 'geolocation' })).state, 'granted');
  const mic = await phone.navigator.permissions.query({ name: 'microphone' });
  assert.equal(mic.fromWebKit, true);
});

test('with no Permissions API in WebKit, the page still has one for where', async () => {
  const phone = page({ permissions: false, answers: { 'where-state': 'denied' } });
  assert.equal((await phone.navigator.permissions.query({ name: 'geolocation' })).state, 'denied');
  await assert.rejects(phone.navigator.permissions.query({ name: 'notifications' }), TypeError);
});

test('his server asks where the phone is, the first time: the app answers, with no bar of his in front of iOS’s question', async () => {
  // iOS not asked yet: the app says "granted" (Whereabouts.state), and asks iOS itself as the page wants to know.
  const phone = page({ shim: true, answers: { 'where-state': 'granted', where: PLACE } });
  const said = await phone.whereAsked();
  assert.deepEqual(said, { ok: true, lat: 40.79, lon: -77.86, accuracy: 35 });
  assert.equal(phone.bar(), null, 'no bar');
  assert.equal(phone.webkitLocated, 0, 'never WebKit’s, which asks again each time the app opens');
});

test('location refused for the app in Settings: his server is told so, with no bar asking for it', async () => {
  const phone = page({ shim: true, answers: { 'where-state': 'denied' } });
  const said = await phone.whereAsked();
  assert.equal(said.ok, false);
  assert.equal(said.code, 1);
  assert.equal(phone.bar(), null);
});

test('his app claims his voice as it opens, as his app on a Home Screen does', async () => {
  const phone = page({ shim: true });
  await settle();
  assert.ok(phone.socket().sent.some((frame) => frame.t === 'voice-claim'));
  const hello = phone.socket().sent.find((frame) => frame.t === 'hello');
  assert.equal(hello.device.app, true, 'known to his server as the phone itself');
});

// `npm run phone` (desktop/scripts/phone.mjs): built with his server's address, and put on the right iPhone.
const { serverAddress, pickPhone } = await import('../desktop/scripts/phone.mjs');

test('the app is built with JESTER_SERVER, else the server this Mac is linked to, else none (it asks)', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'jester-phone-'));
  const storage = path.join(dir, 'storage-local.json');
  fs.writeFileSync(storage, JSON.stringify({ cloudMoved: 'https://jester.example.ts.net' }));
  assert.equal(serverAddress({ JESTER_SERVER: ' http://localhost:8790 ' }, storage), 'http://localhost:8790');
  assert.equal(serverAddress({}, storage), 'https://jester.example.ts.net');
  assert.equal(serverAddress({}, path.join(dir, 'none.json')), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the iPhone it goes on: the only paired one, or the one named; never a simulator or a watch', () => {
  const device = (name, fields = {}) => ({
    identifier: `id-${name}`,
    hardwareProperties: { platform: 'iOS', deviceType: 'iPhone', reality: 'physical', udid: `udid-${name}`, ...fields.hardware },
    connectionProperties: { pairingState: 'paired', ...fields.connection },
    deviceProperties: { name }
  });
  const simulator = device('iPhone 17', { hardware: { reality: 'simulated' } });
  const watch = device('Krish’s Apple Watch', { hardware: { platform: 'watchOS', deviceType: 'appleWatch' } });
  const phone = device('Krish’s iPhone (3)');
  assert.equal(pickPhone([simulator, watch, phone]).phone, phone);
  assert.match(pickPhone([simulator, watch]).problem, /No iPhone is paired/);
  const other = device('Old iPhone');
  assert.match(pickPhone([phone, other]).problem, /More than one iPhone .*--device/);
  assert.equal(pickPhone([phone, other], 'udid-Old iPhone').phone, other);
  assert.equal(pickPhone([phone, other], 'Krish’s iPhone (3)').phone, phone);
  assert.match(pickPhone([phone], 'Nope').problem, /called “Nope”.*“Krish’s iPhone \(3\)”/);
  assert.match(pickPhone([device('Unpaired', { connection: { pairingState: 'unpaired' } })]).problem, /No iPhone is paired/);
});
