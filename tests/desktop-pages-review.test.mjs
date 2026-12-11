/**
 * What a read-through of his window's pages found on 2026-12-10. The worst: on his website, a setting changed while
 * his server was out of reach for a moment wrote every default over the user's settings once it was back.
 *
 * The first test runs the website's real shim (desktop/src/web/shim.js) over a pretend socket, with the real saving
 * (home/settings-save.js). The rest are the pages' own sources, read: nothing here draws a page.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { keepChange } from '../desktop/src/home/settings-save.js';
import { mergeSettings } from '../jester-extension/src/common/constants.js';

const source = (file) => fs.readFileSync(new URL(`../desktop/src/${file}`, import.meta.url), 'utf8');

/** His website's shim, run with just enough of a browser under it: `chrome`, its sockets as they're made, and its timers. */
function website() {
  const sockets = [];
  const timers = [];
  class Socket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.readyState = 0;
      sockets.push(this);
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    close() {}
  }
  const nothing = () => undefined;
  const root = { dataset: {}, classList: { add: nothing, remove: nothing, contains: () => false, toggle: nothing }, style: {} };
  const element = () => new Proxy(function () {}, { get: (_target, key) => (key === 'classList' ? root.classList : key === 'dataset' ? root.dataset : key === 'style' ? {} : element()), set: () => true, apply: () => element(), construct: () => element() });
  const base = {
    WebSocket: Socket, console, setTimeout: (fn) => (timers.push(fn), 0), clearTimeout: nothing, setInterval: () => 0, clearInterval: nothing,
    location: { protocol: 'https:', host: 'jester.example', hash: '', search: '', origin: 'https://jester.example' },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5, standalone: false },
    localStorage: { getItem: () => 'abcdefgh1234', setItem: nothing },
    document: { documentElement: root, visibilityState: 'visible', addEventListener: nothing, getElementById: () => null, createElement: () => element(), body: element(), head: element(), readyState: 'complete', querySelector: () => null },
    addEventListener: nothing, matchMedia: () => ({ matches: false, addEventListener: nothing }), screen: { width: 390, height: 844 }
  };
  const Stub = class {
    constructor() {
      return element();
    }
  };
  const world = new Proxy(base, { has: () => true, get: (target, key) => (key in target ? target[key] : key === Symbol.unscopables ? undefined : typeof key === 'string' && /^[A-Z]/.test(key) && !(key in globalThis) ? Stub : globalThis[key]) });
  base.globalThis = world;
  base.window = world;
  base.self = world;
  vm.createContext(world);
  try {
    vm.runInContext(source('web/shim.js'), world, { filename: 'shim.js' });
  } catch {
    // What comes after `chrome` is set up needs more of a page than this, and isn't what's being tried.
  }
  assert.ok(base.chrome?.storage?.local, 'the shim set chrome.storage up');
  return {
    chrome: base.chrome,
    sockets,
    /** The server takes the newest socket: what was waiting to be sent goes. */
    open() {
      const socket = sockets.at(-1);
      socket.readyState = 1;
      socket.onopen();
      return socket;
    },
    /** The try at reaching him fails, as a browser says it: closed. */
    fail() {
      sockets.at(-1).onclose();
    },
    /** What the shim meant to do later (try again), done now. */
    later() {
      for (const fn of timers.splice(0)) fn();
    },
    /** The server answers a request the page made. */
    answer(socket, frame, reply) {
      socket.onmessage({ data: JSON.stringify({ t: 'reply', id: frame.id, reply }) });
    }
  };
}

const THEIRS = mergeSettings({ enabled: true, continuousAssistant: true, memoryVault: '/Users/k/Vault', jesterVoice: 'bm_george', mailWatch: true, briefMorning: true });

test('a setting changed while his server is out of reach writes nothing: the read that came back empty isn’t “no settings”', async () => {
  const web = website();
  // The page has shown their settings, the server goes (a restart), and they flip a switch.
  const saving = keepChange(web.chrome.storage.local, mergeSettings, { briefMorning: false }, { had: true });
  web.fail();
  assert.equal(await saving, null, 'not kept, and said so');
  web.later();
  const back = web.open();
  assert.deepEqual(back.sent.filter((frame) => frame.t === 'storage' && frame.op === 'set'), [], 'nothing is written when he’s back');

  // What it did until 2026-12-10, shown by leaving out that the page had settings: every default, with the one change.
  const old = website();
  const wiping = keepChange(old.chrome.storage.local, mergeSettings, { briefMorning: false });
  old.fail();
  const written = await Promise.race([wiping, new Promise((resolve) => setImmediate(() => resolve('waiting on the write')))]);
  assert.equal(written, 'waiting on the write');
  old.later();
  const [set] = old.open().sent.filter((frame) => frame.t === 'storage' && frame.op === 'set');
  assert.equal(set.arg.settings.enabled, mergeSettings(undefined).enabled, 'the default for whether he’s on at all');
  assert.equal(set.arg.settings.memoryVault, undefined, 'and no vault: which is why a failed read must never be taken for none');
});

test('in touch with his server, a change is made to their settings as they stand, and all of them are kept', async () => {
  const web = website();
  const socket = web.open();
  const saving = keepChange(web.chrome.storage.local, mergeSettings, { briefMorning: false }, { had: true });
  await new Promise((resolve) => setImmediate(resolve));
  const read = socket.sent.find((frame) => frame.t === 'storage' && frame.op === 'get');
  web.answer(socket, read, { settings: THEIRS });
  await new Promise((resolve) => setImmediate(resolve));
  const write = socket.sent.find((frame) => frame.t === 'storage' && frame.op === 'set');
  web.answer(socket, write, null);
  const kept = await saving;
  assert.deepEqual(kept, { ...THEIRS, briefMorning: false });
  assert.deepEqual(write.arg.settings, { ...THEIRS, briefMorning: false });
});

test('settings.js keeps a change through that, and a change that wasn’t kept is put back and said', () => {
  const settings = source('home/settings.js');
  assert.match(settings, /const kept = await keepChange\(chrome\.storage\.local, mergeSettings, patch, \{ had: !!before \}\);\n\s+if \(!kept\) \{\n\s+settingsChanged\(before\);\n\s+document\.dispatchEvent\(new CustomEvent\('jester\/unsaved'\)\);\n\s+return false;/);
  assert.doesNotMatch(settings, /await chrome\.storage\.local\.set\(\{ settings \}\)/, 'the page writes its settings nowhere else');
  assert.match(source('home/home.js'), /document\.addEventListener\('jester\/unsaved', \(\) => say\(/);
});

test('what’s typed to him and turned away comes back to the box, with why', () => {
  const home = source('home/home.js');
  // The Mac linked to his server, and the server out of reach: main.js answers {ok:false, error}. The box was emptied
  // and the answer never read.
  assert.match(home, /chrome\.runtime\.sendMessage\(\{ type: 'jester\/talk-type', text \}\)\)\n\s+\.then\(\(reply\) => \{\n\s+if \(reply\?\.ok !== false\) return;\n\s+if \(!\$\('text'\)\.value\.trim\(\)\) putInBox\(\$\('type'\), text\);\n\s+say\(String\(reply\.error/);
  assert.match(source('main/main.js'), /if \(!cloudReachable\(\)\) return \{ ok: false, error: 'Jester’s server can’t be reached right now\. Try again in a moment\.' \};/);
});

test('Settings › Messages reads who could be muted whenever its page is shown, not only on a click of its line', () => {
  const page = source('home/messages-page.js');
  assert.match(page, /return \{ draw, shown: \(\) => readChats\(\)\.catch\(\(\) => undefined\) \};/);
  assert.doesNotMatch(page, /\$\('go-messages'\)\.addEventListener\('click'/);
  assert.match(source('home/settings.js'), /if \(screen === 'settings\/messages'\) messagesPage\.shown\(\);/);
});

test('Controls on his website: no answer is an answer that it didn’t work, and what’s on is read again when he’s back', () => {
  const controls = source('controls/controls.js');
  assert.match(controls, /\.then\(\(reply\) => reply \?\? \{ ok: false, why: 'Jester didn’t answer\.' \}\)/);
  assert.match(controls, /else if \(server === 'on' && wasOff\) \{\n\s+wasOff = false;\n\s+if \(options\.active\(\)\) reloadSoon\(\);/);
});

test('his website, back in touch: the orb isn’t left speaking, and cards, offers and briefings are asked for again', () => {
  const home = source('home/home.js');
  assert.match(home, /if \(server === 'off'\) \{\n\s+wasOff = true;[\s\S]{0,500}heardNow = '';\n\s+drawNow\(\);\n\s+mood\('resting'\);/);
  assert.match(home, /askCurrent\(\)\.catch\(\(\) => undefined\);[\s\S]{0,300}refreshCards\(\);[\s\S]{0,200}'jester\/briefings', op: 'list'[\s\S]{0,200}'jester\/offers', op: 'list'/);
});

test('a Google file that’s far too big is said to be; a computer’s switch it didn’t take is said where the button is', () => {
  const settings = source('home/settings.js');
  assert.match(settings, /if \(file\.size > 100_000\) return void \(\$\('mail-error'\)\.textContent = 'That isn’t the file from Google: it’s far too big\.'\);/);
  assert.match(source('home/home.html'), /id="mail-error"/);
  assert.match(source('home/devices-page.js'), /await load\(\);\n\s+return \{ ok: !refused, why: refused \};/);
  assert.match(source('home/home.js'), /saidIfRefused\(devicesPage\.throwSwitch\(remote\.id, \{ sleep:/);
});
