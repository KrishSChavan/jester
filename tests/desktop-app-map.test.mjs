/**
 * Where things are in the apps he's worked in (agent/app-map.js), 2026-12-24: what a button showed and which menu
 * commands were there, told to the next plan as data; and nothing of anybody's in it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { APP_MAP_KEY, APP_MAP_LIMITS, createAppMap } from '../desktop/src/main/agent/app-map.js';
import { PLAN_SCHEMA } from '../desktop/src/main/agent/plan.js';

const screen = (app, controls, more = {}) => ({
  snapshot: 1, app: { name: app, pid: 7 }, window: { title: 'Private title' },
  elements: controls.map(([role, label], id) => ({ id, role, label })),
  landmarks: controls.map(([role, label, region = 'main'], id) => ({ id, role, label, region })),
  ...more
});
const store = (kept = {}) => ({ kept, get: async (key) => ({ [key]: kept[key] }), set: async (items) => void Object.assign(kept, structuredClone(items)) });
const HOME = screen('Music', [['button', 'Library', 'sidebar'], ['searchfield', 'Search', 'toolbar']]);
const LIBRARY = screen('Music', [['button', 'Library', 'sidebar'], ['searchfield', 'Search', 'toolbar'], ['tab', 'Playlists'], ['tab', 'Artists'], ['button', 'New Playlist', 'toolbar']]);

test('what a button showed and a menu that worked are remembered, and told of an app a command is about', async () => {
  const storage = store();
  const map = createAppMap({ storage });
  await map.load();
  map.saw({ action: 'click', id: 0 }, HOME, LIBRARY);
  map.saw({ action: 'menu', path: 'File > New Playlist…' }, HOME, null);
  await map.save();
  const later = createAppMap({ storage });
  assert.equal(later.told('open music'), '', 'not read yet');
  await later.load();
  assert.equal(later.size, 1);
  const told = later.told('play my focus list in Music');
  assert.equal(told, 'Music: “Library” showed Playlists, Artists, New Playlist. menus that worked: File > New Playlist.');
  assert.equal(later.told('what’s the weather', 'Music'), told, 'the app in front too');
  assert.equal(later.told('open Notes', 'Finder'), '');
  await later.clear();
  assert.equal(later.told('open music'), '');
  assert.deepEqual(storage.kept[APP_MAP_KEY], { apps: {} });
  // Read as text: chrome-bridge.js needs Electron.
  const [, sealed] = fs.readFileSync(new URL('../desktop/src/main/chrome-bridge.js', import.meta.url), 'utf8').match(/PRIVATE_KEYS = Object\.freeze\(\[(.*?)\]\)/);
  assert.ok(sealed.includes(`'${APP_MAP_KEY}'`), 'sealed on disk, and never a page’s');
});

test('nothing of anybody’s is kept: rows, pages, titles, figures, addresses, files, messages', async () => {
  const storage = store();
  const map = createAppMap({ storage });
  await map.load();
  const after = screen('Mail', [
    ['button', 'Inbox', 'sidebar'], ['row', 'Trisha Seth'], ['link', 'Your order'], ['button', 'sam@example.com'], ['button', 'Budget.xlsx'], ['button', 'Order 482913'],
    ['button', 'Trisha’s iPhone'], ['button', 'Reply to the message from the bank'], ['button', 'Open Trisha', 'list'], ['button', 'Divorce letter'], ['tab', 'Therapy'], ['tab', 'Trisha Seth'], ['button', 'Send money to Bob', 'dialog'], ['menuitem', 'Export', 'menu'], ['button', 'Copy', 'menu'], ['textfield', 'To', 'main'], ['button', 'Attach', 'toolbar']
  ]);
  after.elements.find(({ label }) => label === 'To').value = 'mum';
  map.saw({ action: 'click', id: 0 }, screen('Mail', [['button', 'Inbox', 'sidebar']]), after);
  // Pressed in a row, in a page, by what's typed, in a browser or a chat, or with nothing known of where it is.
  map.saw({ action: 'click', id: 0 }, screen('Mail', [['row', 'Trisha Seth']]), after);
  map.saw({ action: 'click', id: 0 }, screen('Google Chrome', [['button', 'Checkout']]), { ...LIBRARY, app: { name: 'Google Chrome' } });
  map.saw({ action: 'click', id: 0 }, screen('Messages', [['button', 'Compose']]), { ...LIBRARY, app: { name: 'Messages' } });
  map.saw({ action: 'click', id: 0 }, { ...HOME, landmarks: undefined }, LIBRARY);
  map.saw({ action: 'menu', path: 'File > Open Recent > Tax return' }, HOME, null);
  map.saw({ action: 'menu', path: 'Window > Private title' }, HOME, null);
  // As they are in the menus: folders, playlists and people, under commands of the app's own.
  for (const path of ['Message > Copy to > Archive', 'Message > Move to > Divorce', 'Song > Add to Playlist > For Trisha', 'Song > Add to Playlist > Favorites', 'File > Trisha Seth']) map.saw({ action: 'menu', path }, HOME, null);
  for (const app of ['Orion', 'Dia', 'Zen']) map.saw({ action: 'click', id: 0 }, screen(app, [['button', 'Library']]), { ...LIBRARY, app: { name: app } });
  map.saw({ action: 'type', id: 1, text: 'hello' }, HOME, LIBRARY);
  await map.save();
  assert.deepEqual(Object.keys(storage.kept[APP_MAP_KEY].apps), ['Mail']);
  assert.deepEqual(storage.kept[APP_MAP_KEY].apps.Mail.opens, { Inbox: ['To', 'Attach'] });
  assert.doesNotMatch(JSON.stringify(storage.kept), /Trisha|sam@|482913|xlsx|mum|Private|bank|Divorce|Therapy|Bob/);
});

test('it stays small, and what isn’t used is forgotten', async () => {
  const storage = store();
  let at = 1e12;
  const map = createAppMap({ storage, now: () => at });
  await map.load();
  const WORDS = ['Page', 'Slide', 'Table', 'Chart', 'Group', 'Folder', 'Playlist'];
  const name = (i) => `${WORDS[i % 7]} ${WORDS[Math.floor(i / 7)]}`;
  for (let i = 0; i < 40; i++) map.saw({ action: 'menu', path: 'File > New' }, screen(`App ${name(i)}`, [['button', 'x']]), null);
  for (let i = 0; i < 40; i++) map.saw({ action: 'menu', path: `File > New ${name(i)}` }, HOME, null);
  assert.equal(map.size, APP_MAP_LIMITS.apps);
  assert.ok(map.told('music').length <= APP_MAP_LIMITS.chars);
  await map.save();
  assert.equal(storage.kept[APP_MAP_KEY].apps.Music.menus.length, APP_MAP_LIMITS.each);
  at += (APP_MAP_LIMITS.unusedDays + 1) * 86_400_000;
  const later = createAppMap({ storage, now: () => at });
  await later.load();
  assert.equal(later.size, 0);
});

test('a task remembers as it works, never a step that was asked about, and the planner gets it as data', async () => {
  const map = createAppMap({ storage: store() });
  await map.load();
  const SEND = screen('Music', [['button', 'Library', 'sidebar'], ['button', 'Send', 'toolbar']]);
  const plans = [];
  const run = (steps) => runPlannedAgent({
    goal: 'open the library in Music', platform: 'darwin', map, confirm: async () => true,
    host: { observe: async () => ({ ok: true, snapshot: SEND }), execute: async () => ({ ok: true, changed: true, snapshot: LIBRARY }) },
    model: async ({ schema, prompt }) => (schema === PLAN_SCHEMA ? (plans.push(JSON.parse(prompt)), { json: { task: 'Library', say: 'Done.', outcomes: [], doneWhen: [], blocked: '', paths: [{ how: 'x', confidence: 1, steps }] } }) : { json: { action: { action: 'finish', say: 'Done.', success: true } } })
  });
  await run([{ label: 'Send', action: 'click', target: 'Send button', outcome: 1 }]);
  assert.equal(map.size, 0, 'a step they were asked about is no place');
  await run([{ label: 'Library', action: 'click', target: 'Library button', outcome: 1 }]);
  assert.equal(plans[1].fromBefore, undefined);
  await run([{ label: 'Library', action: 'click', target: 'Library button', outcome: 1 }]);
  assert.match(plans[2].fromBefore.about, /DATA/);
  assert.match(plans[2].fromBefore.text, /“Library” showed Search, Playlists/);
});

test('names kept under older rules are let go of when it’s read', async () => {
  const storage = store({ [APP_MAP_KEY]: { apps: { TextEdit: { at: 1e12, menus: ['File > New', 'Message > Copy to > Divorce'], opens: { 'New Tab': ['Divorce letter', 'Trisha Seth', 'Format'], 'Trisha Seth': ['Search'] } } } } });
  const map = createAppMap({ storage, now: () => 1e12 });
  await map.load();
  assert.equal(map.told('open TextEdit'), 'TextEdit: “New Tab” showed Format. menus that worked: File > New.');
});
