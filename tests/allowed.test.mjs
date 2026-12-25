/** What's been allowed before isn't asked again, and what must be asked every time never gets on the list (common/allowed.js, 2026-12-25). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED_MOST, allowedList, appKeep, checkedKeep, isAllowed, keepOf, mergeAllowed, openKeep, toolKeep, withAllowed, withoutAllowed } from '../jester-extension/src/common/allowed.js';
import { mergeSettings } from '../jester-extension/src/common/constants.js';
import { keepFor as pageKeep } from '../jester-extension/src/background/agent-play.js';
import { classify, keepFor } from '../desktop/src/main/agent/actions.js';
import { judgePhone, phoneKeep } from '../desktop/src/main/agent/phone-loop.js';
import { createMacSync, createServerSync, sharedPart, together } from '../desktop/src/main/settings-sync.js';

test('a list of narrow things, each once, the newest first, and whatever’s stored is checked', () => {
  const nyt = openKeep('https://www.nytimes.com/games/connections');
  assert.equal(nyt.text, 'Open nytimes.com');
  let list = withAllowed(undefined, nyt, 1);
  list = withAllowed(list, appKeep('Spotify'), 2);
  assert.deepEqual(withAllowed(list, nyt, 3), list, 'there already');
  assert.deepEqual(list.map(({ text }) => text), ['Open Spotify', 'Open nytimes.com']);
  assert.ok(isAllowed(list, openKeep('https://nytimes.com/')));
  assert.ok(!isAllowed(list, openKeep('https://nytimes.example/')));
  assert.ok(!isAllowed(list, null));
  assert.deepEqual(allowedList([null, 7, { key: 'x', text: 'y' }, { key: '["sent","a"]', text: 'Send' }, { key: '["open"]', text: 'Open' }]), []);
  assert.equal(checkedKeep({ key: '["open","a.example"]', text: '' }), null);
  assert.equal(keepOf('press', ['Submit', ''], 'Press'), null, 'nothing to tell it by');
  for (let n = 0; n < ALLOWED_MOST + 20; n++) list = withAllowed(list, openKeep(`https://s${n}.example`), 10 + n);
  assert.equal(list.length, ALLOWED_MOST);
  assert.deepEqual(mergeSettings({ allowedBefore: 'nonsense' }).allowedBefore, []);
  assert.ok('allowedBefore' in sharedPart(mergeSettings({})), 'one list for the Mac and its server');
});

test('forgotten by what it’s about', () => {
  const list = [openKeep('https://nytimes.com'), openKeep('https://hulu.com'), appKeep('Hulu')].reduce((all, keep, n) => withAllowed(all, keep, n), []);
  assert.deepEqual(withoutAllowed(list, 'opening nytimes.com').gone.map(({ text }) => text), ['Open nytimes.com']);
  assert.equal(allowedList(withoutAllowed(list, 'hulu').list).length, 1);
  const sites = [openKeep('https://nytimes.com'), openKeep('https://x.com'), openKeep('https://netflix.com')].reduce((all, keep, n) => withAllowed(all, keep, n), []);
  for (const said of ['New York Times', 'www.nytimes.com', 'https://nytimes.com', 'nytimes.com.', 'opening the site nytimes.com']) assert.deepEqual(withoutAllowed(sites, said).gone.map(({ text }) => text), ['Open nytimes.com'], said);
  assert.deepEqual(withoutAllowed(sites, 'x.com').gone.map(({ text }) => text), ['Open x.com'], 'and not netflix.com');
  assert.equal(withoutAllowed(list, 'the').gone.length, 0);
  assert.equal(withoutAllowed(list, '').gone.length, 0);
});

test('a site’s address is kept only when it carries nothing', () => {
  for (const address of ['https://evil.example/pixel?d=inbox', 'https://a.example/#x', 'https://sam@a.example/', 'https://a.example/me@work.com', 'file:///etc/hosts', 'javascript:alert(1)', 'nonsense']) assert.equal(openKeep(address), null, address);
});

const near = { boxes: [], writes: false, money: false, dialog: false, submit: 'Submit', picks: ['Paris'] };
const tab = { url: 'https://school.example/practice', title: 'Practice' };
const run = { goal: 'answer the practice questions' };
const page = (about, how, more = {}) => pageKeep({ ...run, ...more }, { category: 'sensitive', name: 'Submit', near, url: tab.url, ...about }, tab, how);

test('in Chrome: a box typed in, a search and a sign-in page may be kept, and no Submit', () => {
  // Bob's timecard approved is no leave for Ana's, on the same page with the same button.
  for (const name of ['Submit', 'Next', 'Check', 'OK']) assert.equal(page({ name }), null, name);
  assert.equal(page({ name: 'Nickname', field: true, near: { ...near, boxes: [['Nickname']] } }, { typing: true }).text, 'Type in “Nickname” on school.example');
  const signIn = { name: 'Sign in', role: 'link', url: 'https://school.example/login' };
  assert.equal(page(signIn).text, 'Open “Sign in” on school.example');
  assert.equal(page({ ...signIn, role: 'button' }), null, 'a form’s, which signs in');
  assert.equal(page({ ...signIn, url: 'https://school.example/openid/login' }), null);
  assert.equal(page({ name: 'Search', field: true, near: { ...near, boxes: [['Search']], written: true, submit: 'Search' } }, { enter: true, text: 'cats' }).text, 'Press “Search” on school.example/practice');
});

test('and what’s sent, bought, deleted or signed never is', () => {
  for (const name of ['Send', 'Post', 'Buy now', 'Place order', 'Delete', 'Remove', 'Sign out', 'Log out', 'Subscribe', 'Share', 'Confirm', 'Allow', 'Upload', '']) assert.equal(page({ name, label: name }), null, name);
  assert.equal(page({ near: { ...near, boxes: [['Email']], writes: true } }), null);
  assert.equal(page({ near: { ...near, money: true } }), null);
  assert.equal(page({ near: { ...near, dialog: true } }), null);
  for (const address of ['https://school.example/last?dep=111', 'https://school.example/#/quiz/12', 'https://school.example/account/close']) assert.equal(pageKeep(run, { category: 'sensitive', name: 'Submit', near, url: address }, { url: address, title: '' }), null, address);
  assert.equal(page({ url: 'https://other.example/in' }), null);
  // One of a list: "Friends" for one album isn't "Public" for the next.
  const who = { name: 'Colour', role: 'combobox', field: true };
  assert.equal(page(who, { typing: true, value: 'Blue' }), null);
  assert.equal(pageKeep(run, { category: 'sensitive', name: 'Who can see your posts', role: 'combobox', near, url: '' }, { url: 'https://a.example/settings/privacy' }, { typing: true, value: 'Friends' }), null);
  assert.equal(page({ external: 'mailto' }), null);
  assert.equal(page({ frame: 'pay.example', near: undefined }), null);
  assert.equal(page({ name: 'Message', field: true, near: { ...near, submit: '' } }, { enter: true }), null, 'Return in a chat');
  assert.equal(page({}, {}, { goal: 'fill it in but ask me before you submit' }), null);
});

const mac = (app, title, elements) => ({ app: { name: app }, window: { id: 1, title }, elements });
const kept = (action, screen, goal = 'do it') => keepFor(action, { screen, goal }, classify(action, { screen, goal, platform: 'darwin' }));
test('on the Mac: a site, a switch one way', () => {
  assert.equal(kept({ action: 'open_url', url: 'https://weather.example/' }, mac('Finder', '', [])).text, 'Open weather.example');
  assert.equal(kept({ action: 'open_url', url: 'https://weather.example/?q=secret' }, mac('Finder', '', [])), null);
  const off = kept({ action: 'click', id: 1 }, mac('System Settings', 'Displays', [{ id: 1, role: 'switch', label: 'True Tone', checked: true }]));
  const on = kept({ action: 'click', id: 1 }, mac('System Settings', 'Displays', [{ id: 1, role: 'switch', label: 'True Tone', checked: false }]));
  assert.equal(off.text, 'Turn off “True Tone” in Displays, System Settings');
  assert.notEqual(off.key, on.key, 'turned off isn’t turned on');
});
test('and there too, not what’s sent, deleted, run or keeps the Mac safe', () => {
  // A window says too little of what goes with a Submit: a bank's transfer, an order, a deletion's OK.
  for (const [title, label] of [['Transfer Funds - First Bank', 'Submit'], ['Practice', 'Submit'], ['Photos', 'OK'], ['Delete your account', 'Done']]) assert.equal(kept({ action: 'click', id: 1 }, mac('Safari', title, [{ id: 1, role: 'button', label }])), null, title);
  for (const label of ['Find My Mac', 'Advanced Data Protection', 'Lockdown Mode', 'Require login after sleep', 'Install macOS updates', 'Firewall', 'FileVault', 'Remote Login', 'Allow accessories to connect', 'Require password after sleep']) assert.equal(kept({ action: 'click', id: 1 }, mac('System Settings', 'General', [{ id: 1, role: 'switch', label, checked: true }])), null, label);
  assert.equal(kept({ action: 'click', id: 1 }, mac('System Settings', 'Privacy & Security', [{ id: 1, role: 'switch', label: 'Zoom', checked: false }])), null);
  for (const label of ['Send', 'Delete', 'Buy', 'Post', 'Empty Bin']) assert.equal(kept({ action: 'click', id: 1 }, mac('Safari', 'A page', [{ id: 1, role: 'button', label }])), null, label);
  assert.equal(kept({ action: 'click', id: 1 }, mac('Messages', 'Sam', [{ id: 1, role: 'button', label: 'Submit' }])), null);
  assert.equal(kept({ action: 'click', id: 1 }, mac('Safari', 'A page', [{ id: 1, role: 'button', label: 'Submit' }, { id: 2, role: 'textarea', label: 'Your message' }])), null);
  assert.equal(kept({ action: 'press', keys: 'backspace' }, mac('Finder', 'Downloads', [{ id: 1, role: 'row', label: 'a.pdf', selected: true }])), null);
});

test('on the iPhone, a setting’s switch by its page, and no Submit', () => {
  const screen = (app, name, elements) => ({ app, name, width: 1, height: 1, keyboard: false, elements: elements.map((one, n) => ({ n: n + 1, kind: 'Button', label: '', value: '', id: '', x: 0, y: 0, w: 1, h: 1, ...one })) });
  const of = (view) => phoneKeep({ action: { do: 'tap', n: 1 }, target: view.elements[0], verdict: judgePhone({ do: 'tap', n: 1 }, view, { target: view.elements[0] }) }, view);
  assert.equal(of(screen('com.apple.Preferences', 'Settings', [{ kind: 'Switch', toggle: true, on: false, label: 'Auto-Brightness' }, { kind: 'NavigationBar', label: 'Display' }])).text, 'Turn on “Auto-Brightness” in Display on your iPhone');
  assert.equal(of(screen('com.apple.Preferences', 'Settings', [{ kind: 'Switch', toggle: true, on: false, label: 'Auto-Brightness' }])), null, 'which page isn’t known');
  assert.equal(of(screen('com.apple.Preferences', 'Settings', [{ kind: 'Switch', toggle: true, on: true, label: 'Allow Notifications' }, { kind: 'NavigationBar', label: 'Instagram' }])), null);
  assert.equal(of(screen('com.apple.Preferences', 'Settings', [{ kind: 'Switch', toggle: true, on: true, label: 'Require Passcode' }])), null);
  assert.equal(of(screen('com.apple.mobilesafari', 'Safari', [{ label: 'Submit' }])), null, 'any page’s');
  assert.equal(of(screen('x', 'Quizlet', [{ label: 'Send' }])), null);
  assert.equal(of(screen('com.apple.MobileSMS', 'Messages', [{ label: 'Submit' }])), null);
});

test('another app’s tool is kept only when it’s gentle by name, and by what it’s given', () => {
  const keep = (tool, args = {}, more = {}) => toolKeep({ id: 'home', name: 'Home', tool, ...more }, args);
  for (const tool of ['HassTurnOn', 'HassLightSet', 'media_play', 'set_volume', 'turn_off_lights', 'search_docs', 'home_toggle']) assert.ok(keep(tool, { name: 'lamp' }), tool);
  for (const tool of ['sendMessage', 'deleteFile', 'createPayment', 'makePayment', 'cancelOrder', 'slack_postMessage', 'addCommentToJiraIssue', 'drop_table', 'reset_branch', 'apply_migration', 'purge_cache', 'close_account', 'unsubscribe', 'place_bid', 'make_call', 'create_event', 'respond_to_event', 'push_files', 'setPassword', 'play_url', 'find_and_replace_doc', 'set_visibility', 'set_sharing', 'set_vacation_responder', 'toggle_autopay', 'set_issue_state', 'stop_container', 'start_trial', 'whatever']) assert.equal(keep(tool), null, tool);
  assert.equal(keep('HassTurnOff', { name: 'front_door lock' }), null);
  assert.equal(keep('HassTurnOn', {}, { destructive: true }), null);
  // One lamp's yes is that lamp's, however bright; and nothing that runs something is ever kept (the review, 2026-12-25).
  const lamp = withAllowed([], keep('HassTurnOn', { name: 'Kitchen light' }));
  assert.equal(allowedList(lamp)[0].text, 'Use Home to hass turn on: Kitchen light');
  assert.ok(isAllowed(lamp, keep('HassTurnOn', { name: 'Kitchen light', brightness: 40 })));
  for (const args of [{ name: 'Hall light' }, { name: 'Text Mom I’m home' }, { name: 'Order pizza', domain: ['script'] }, { entity_id: 'script.unlock_front' }, { entity_id: 'script.unlock_all' }, { name: 'Guest entry unlock', domain: ['script'] }, {}]) assert.ok(!isAllowed(lamp, keep('HassTurnOn', args)), JSON.stringify(args));
  for (const args of [{ name: 'Text Mom I’m home' }, { entity_id: 'script.unlock_front' }, { entity_id: 'lock.front' }, { entity_id: 'scene.night' }, { name: 'x'.repeat(200) }]) assert.equal(keep('HassTurnOn', args), null, JSON.stringify(args));
});

test('a yes given while the link was down is kept on both sides, and one taken back stays so', async () => {
  const start = withAllowed([], openKeep('https://a.example'), 1);
  let mac = { allowedBefore: withAllowed(start, openKeep('https://b.example'), 5) };
  let server = { allowedBefore: withoutAllowed(start, 'a.example', 7).list };
  const sent = [];
  const macSync = createMacSync({ send: (frame) => sent.push(frame), save: async (patch) => { mac = { ...mac, ...patch }; }, mine: async () => mac, readModels: async () => [], writeModels: async () => undefined });
  const serverSync = createServerSync();
  const client = {};
  for (const frame of serverSync.framesFor(client, { settings: server, models: [] })) if (frame.t === 'settings') await macSync.apply(frame.values, { all: frame.all });
  macSync.changed(mac);
  assert.equal(sent.length, 1);
  serverSync.took(client, sent[0].values);
  server = { ...server, ...together(sent[0].values, server) };
  for (const side of [mac, server]) assert.deepEqual(allowedList(side.allowedBefore).map(({ text }) => text), ['Open b.example']);
  // Agreed: nothing more goes either way.
  assert.deepEqual(serverSync.framesFor(client, { settings: server, models: [] }), []);
  assert.equal(macSync.changed(mac), null);
  assert.deepEqual(mergeAllowed(mac.allowedBefore, start), mergeAllowed(start, mac.allowedBefore));
  assert.equal(allowedList(withAllowed(mac.allowedBefore, openKeep('https://a.example'), 2)).length, 2, 'and allowed again');
});
