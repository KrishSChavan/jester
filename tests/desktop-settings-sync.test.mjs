// One Jester's settings while a Mac is linked to his server (the user, 2026-12-05: "the settings window from the menu
// bar is different than the settings window from the inside of jester ... fix that to be the same now and for future
// updates"). Shared settings go both ways; a computer's own stay on it; models go from the server to the Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEVICE_SETTINGS, checkedModels, checkedSettings, createMacSync, createServerSync, mergedModels, sharedChanges, sharedPart } from '../desktop/src/main/settings-sync.js';
import { MAC_PAGES } from '../desktop/src/home/places.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '../desktop/src', file), 'utf8');

/** Controls on the Mac's pages and rows that aren't settings of their own (or are one by another name). */
const NOT_SETTINGS = { messagesReadFull: 'messagesRead', 'messages-mute-pick': null, 'cloud-server': null, 'cloud-password': null };

test('every control on a page or row that’s the Mac’s own is a setting that stays on the Mac', () => {
  const html = read('home/home.html');
  const ids = [];
  for (const page of MAC_PAGES) {
    const at = html.indexOf(`data-screen="${page}"`);
    for (const match of html.slice(at, html.indexOf('</section>', at)).matchAll(/<(?:input|select|textarea)[^>]*id="([^"]+)"/g)) ids.push(match[1]);
  }
  for (const row of html.matchAll(/<(label|div)[^>]*class="[^"]*computer-only[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)) {
    for (const match of row[2].matchAll(/<(?:input|select|textarea)[^>]*id="([^"]+)"/g)) ids.push(match[1]);
  }
  assert.ok(ids.length > 15, 'found the Mac’s controls');
  for (const id of ids) {
    const key = Object.hasOwn(NOT_SETTINGS, id) ? NOT_SETTINGS[id] : id;
    if (key) assert.ok(DEVICE_SETTINGS.includes(key), `${key} is on a page or row of the Mac’s own, so it’s listed in DEVICE_SETTINGS (settings-sync.js), or in NOT_SETTINGS here`);
  }
});

test('a setting is shared unless it’s a computer’s own', () => {
  assert.deepEqual(sharedPart({ cameraDeviceId: 'x', gesturesEnabled: false, messagesEnabled: true, assistantBehind: true, somethingNew: 3 }), { assistantBehind: true, somethingNew: 3 });
  assert.deepEqual(sharedChanges({ a: 1, b: [1], cameraDeviceId: 'x' }, { a: 1, b: [2], cameraDeviceId: 'y', c: true }), { b: [2], c: true });
  assert.equal(checkedSettings({ cameraDeviceId: 'x' }), null, 'only a computer’s own: nothing');
  assert.deepEqual(checkedSettings({ voiceEnabled: true, enabled: false, ['__proto__']: { bad: 1 } }), { voiceEnabled: true });
  assert.equal(checkedSettings('nope'), null);
  assert.equal(checkedSettings([1]), null);
});

/** A Mac's side, with what it sends and saves kept. */
function mac({ connected = true, models = [] } = {}) {
  const sent = [];
  const saved = [];
  const world = { stored: {}, models };
  const sync = createMacSync({
    send: (frame) => (connected ? (sent.push(frame), true) : false),
    save: async (patch) => {
      saved.push(patch);
      world.stored = { ...world.stored, ...patch };
    },
    readModels: async () => world.models,
    writeModels: async (next) => {
      world.models = next;
    }
  });
  return { sync, sent, saved, world };
}

test('on a Mac: the server’s settings are taken; its own shared changes go up, and what came down never goes back', async () => {
  const { sync, sent, saved, world } = mac();
  // Nothing's sent before the server's said what its are.
  assert.equal(sync.changed({ voiceEnabled: false }), null);
  await sync.apply({ voiceEnabled: true, assistantBehind: false, cameraDeviceId: 'servers' }, { all: true });
  assert.deepEqual(saved, [{ voiceEnabled: true, assistantBehind: false }], 'a computer’s own never comes from the server');
  // What it just took: no echo.
  assert.equal(sync.changed({ ...world.stored, cameraDeviceId: 'mine' }), null);
  // A shared change here goes up; a computer's own doesn't.
  assert.deepEqual(sync.changed({ ...world.stored, assistantBehind: true, gesturesEnabled: false }), { assistantBehind: true });
  assert.deepEqual(sent, [{ t: 'settings', values: { assistantBehind: true } }]);
  assert.equal(sync.changed({ ...world.stored, assistantBehind: true }), null, 'sent once');
  // A change from the server meanwhile is taken, and not sent back.
  await sync.apply({ jesterVoice: 'bm_george' });
  assert.equal(sync.changed({ ...world.stored, assistantBehind: true }), null);
  // The link down: nothing goes till the server's said its settings again.
  sync.reset();
  assert.equal(sync.changed({ ...world.stored, voiceEnabled: false }), null);
  assert.equal(sent.length, 1);
});

test('on a Mac: a setting it has that the server hasn’t goes up once the server’s are in', async () => {
  const { sync, sent } = mac();
  await sync.apply({ voiceEnabled: true }, { all: true });
  sync.changed({ voiceEnabled: true, voicePillPosition: 'top' });
  assert.deepEqual(sent, [{ t: 'settings', values: { voicePillPosition: 'top' } }]);
});

test('on a Mac: the server’s models are kept, each one’s cooldown here kept while it’s the same connection', async () => {
  const mine = [
    { id: 'a', provider: 'anthropic', model: 'one', key: 'k1', uses: ['talk'], cooldownUntil: 999 },
    { id: 'b', provider: 'groq', model: 'two', key: 'k2', uses: ['act'], cooldownUntil: 50 }
  ];
  const { sync, world } = mac({ models: mine });
  await sync.models([
    { id: 'b', provider: 'groq', model: 'three', key: 'k2', uses: ['act'], cooldownUntil: 7 },
    { id: 'a', provider: 'anthropic', model: 'one', key: 'k1', uses: ['talk'], cooldownUntil: 0 }
  ]);
  assert.deepEqual(world.models, [
    { id: 'b', provider: 'groq', model: 'three', key: 'k2', uses: ['act'], cooldownUntil: 0 },
    { id: 'a', provider: 'anthropic', model: 'one', key: 'k1', uses: ['talk'], cooldownUntil: 999 }
  ]);
  const before = world.models;
  await sync.models([{ id: 'b', provider: 'groq', model: 'three', key: 'k2', uses: ['act'] }, { id: 'a', provider: 'anthropic', model: 'one', key: 'k1', uses: ['talk'] }]);
  assert.equal(world.models, before, 'the same set-up: nothing written');
  assert.equal(checkedModels('nope'), null);
  assert.deepEqual(mergedModels([], mine), []);
});

test('on the server: a Mac that links is sent everything, then what changes; its own change isn’t sent back to it', () => {
  const server = createServerSync();
  const one = {};
  const two = {};
  const models = [{ id: 'a', provider: 'anthropic', model: 'one', key: 'k', cooldownUntil: 5 }];
  let frames = server.framesFor(one, { settings: { voiceEnabled: true, cameraDeviceId: 'server' }, models });
  assert.deepEqual(frames, [
    { t: 'settings', all: true, values: { voiceEnabled: true } },
    { t: 'models', connections: [{ id: 'a', provider: 'anthropic', model: 'one', key: 'k' }] }
  ]);
  server.framesFor(two, { settings: { voiceEnabled: true }, models });
  assert.deepEqual(server.framesFor(one, { settings: { voiceEnabled: true }, models }), [], 'nothing new');
  // A model's cooldown on the server isn't a change of set-up.
  assert.deepEqual(server.framesFor(one, { settings: { voiceEnabled: true }, models: [{ ...models[0], cooldownUntil: 99 }] }), []);
  // Mac one changes something: kept, and sent to Mac two alone.
  server.took(one, { assistantBehind: true });
  const now = { voiceEnabled: true, assistantBehind: true };
  assert.deepEqual(server.framesFor(one, { settings: now, models }), []);
  assert.deepEqual(server.framesFor(two, { settings: now, models }), [{ t: 'settings', values: { assistantBehind: true } }]);
  // Gone and back: everything again.
  server.forget(one);
  frames = server.framesFor(one, { settings: now, models });
  assert.equal(frames[0].all, true);
});

test('the link carries settings both ways, and a Mac takes none before its own have moved to the server', () => {
  const hands = read('main/remote-hands.js');
  assert.match(hands, /\} else if \(frame\.t === 'settings'\) \{\n[^\n]*\n\s+onSettings\(frame\.values, client\);/);
  assert.match(hands, /onJoin\(client\);/);
  assert.match(hands, /onLeave\(client\);/);
  const main = read('main/main.js');
  assert.match(main, /if \(!moved && \(await storage\.local\.get\('cloudMoved'\)\)\.cloudMoved !== cloudTarget\.origin\) \{\n\s+heldFromServer\.push\(frame\);/);
  assert.match(main, /if \(frame\.already\) for \(const one of held\) fromServer\(one, \{ moved: true \}\)/);
  // The web search key goes to its Macs too (web-search.js): kept there for when one's Jester is on its own.
  assert.match(main, /if \(area === 'local' && SERVER && \(changes\.settings \|\| changes\.modelConnections \|\| changes\.webSearch\)\) settingsToMacs\(\)/);
  assert.match(main, /else if \(frame\.t === 'search'\) await macSync\.search\(frame\.brave\);/);
  assert.match(main, /if \(area === 'local' && macSync && changes\.settings\) storage\.local\.get\('settings'\)\.then\(\(\{ settings: stored \}\) => macSync\?\.changed\(stored \|\| \{\}\)\)/);
  assert.match(main, /serverSync\.took\(client, checked\);\n\s+await saveSettings\(together\(checked, /);
});

test('the web search key goes from the server to its Macs when it’s set or changed, and its removal too', async () => {
  const KEY = 'BSA-key_0123456789abcdef';
  const server = createServerSync();
  const mac = {};
  const settings = { voiceEnabled: true };
  assert.deepEqual(server.framesFor(mac, { settings, models: [], search: '' }).map((frame) => frame.t), ['settings'], 'no key: nothing about it');
  assert.deepEqual(server.framesFor(mac, { settings, models: [], search: KEY }), [{ t: 'search', brave: KEY }]);
  assert.deepEqual(server.framesFor(mac, { settings, models: [], search: KEY }), [], 'the same key: nothing');
  assert.deepEqual(server.framesFor(mac, { settings, models: [], search: '' }), [{ t: 'search', brave: '' }], 'removed on the server: removed on the Mac');
  const fresh = {};
  assert.deepEqual(server.framesFor(fresh, { settings, models: [], search: KEY }).map((frame) => frame.t), ['settings', 'search'], 'a Mac that links is sent it');

  const kept = [];
  const sync = createMacSync({ send: () => true, save: async () => undefined, readModels: async () => [], writeModels: async () => undefined, writeSearch: async (key) => kept.push(key) });
  await sync.search(KEY);
  await sync.search('');
  // An older server's frame, {t: 'search', key}: another service's key, so it's never taken for this one's.
  await sync.search({ t: 'search', key: KEY }.brave);
  await sync.search('not a key; rm -rf');
  await sync.search({ key: 'x' });
  assert.deepEqual(kept, [KEY, ''], 'only a key or nothing is kept');
});
