import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, parseSequence } from '../desktop/src/main/voice-commands.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';

// 2026-12-17: "Minimize all of my windows and highlight all the documents on my desktop on the right side" was one
// minimize, of an app called "all of my windows and highlight…", which "isn't open".
const SAID = 'Minimize all of my windows and highlight all the documents on my desktop on the right side';
const TAIL = 'highlight all the documents on my desktop on the right side';
const HIDE_SAID = 'Hide all of my windows and highlight all the documents on my desktop on the right side';
const APPS = ['Spotify', 'Finder', 'Notes', 'Google Chrome', 'Visual Studio Code', 'Messages', 'Terminal'];
// "Minimize" is to the Dock, "hide" and "clear" hidden (tests/desktop-minimize-real.test.mjs, 2026-12-17).
const ALL = { kind: 'minimize', all: true, how: 'minimize' };
const HIDE_ALL = { kind: 'minimize', all: true, how: 'hide' };
const allFor = (said) => (/^minimi/i.test(said) ? ALL : HIDE_ALL);

test('the failing sentence is every window put away, then the rest as its own words', () => {
  assert.deepEqual(parseSequence(SAID, { apps: APPS }), [ALL, { kind: 'unknown', text: TAIL }]);
  assert.deepEqual(parseSequence(`${SAID}.`, { apps: APPS }), [ALL, { kind: 'unknown', text: `${TAIL}.` }]);
});

// Real apps on the user's Mac whose names are near ordinary words: "the apps" is Apps, "the screen" near Screenshot.
const NEAR = [...APPS, 'Apps', 'Screenshot', 'Maps'];

test('every window, said the ways people say it', () => {
  for (const said of [
    'Minimize all of my windows', 'minimize all my windows', 'hide all windows', 'Minimize everything', 'minimize all apps',
    'minimize all', 'Clear my screen.', 'clear the screen', 'Hide all open windows', 'minimize my windows', 'minimize the windows',
    'minimize all my open windows', 'minimize all windows on my screen', 'minimize everything on my screen', 'hide my windows',
    'minimize every window', 'minimize the apps', 'minimize my apps', 'minimize the screen', 'hide everything'
  ]) {
    assert.deepEqual(parseCommand(said, { apps: NEAR }), allFor(said), said);
  }
  // "The window" is still only the one in front.
  assert.deepEqual(parseCommand('minimize the window', { apps: NEAR }), { kind: 'minimize', app: null, heard: null, how: 'minimize' });
  // "Show desktop" is the system's own, which saying it again undoes; Mission Control has its own words.
  for (const said of ['show desktop', 'show the desktop', 'Show me the desktop', 'show me my desktop', 'Go to the desktop']) {
    assert.deepEqual(parseCommand(said, { apps: NEAR }), { kind: 'action', action: 'SHOW_DESKTOP' }, said);
  }
  assert.deepEqual(parseCommand('Show me all my windows', { apps: APPS }), { kind: 'action', action: 'SHOW_ALL_WINDOWS' });
});

test('said other ways, the windows are still put away and the rest is cut off on its own', () => {
  const cases = [
    ['Hide all open windows, then select all the documents on the right side of the desktop', 'select all the documents on the right side of the desktop'],
    ['minimize my windows and highlight the documents', 'highlight the documents'],
    ['minimize the windows and highlight the documents', 'highlight the documents'],
    ['Minimize the apps and highlight all the documents on my desktop', 'highlight all the documents on my desktop'],
    ['Minimize the screen and highlight all the documents on my desktop', 'highlight all the documents on my desktop'],
    ['minimize everything on my screen and then highlight the documents', 'highlight the documents']
  ];
  for (const [said, rest] of cases) assert.deepEqual(parseSequence(said, { apps: NEAR }), [allFor(said), { kind: 'unknown', text: rest }], said);
});

test('"minimize" takes only an app\'s name; words that name none are something else', () => {
  assert.deepEqual(parseCommand('Minimize Spotify', { apps: APPS }), { kind: 'minimize', app: 'Spotify', heard: 'spotify', how: 'minimize' });
  assert.deepEqual(parseCommand('minimize', { apps: APPS }), { kind: 'minimize', app: null, heard: null, how: 'minimize' });
  assert.deepEqual(parseCommand('Minimize this window.', { apps: APPS }), { kind: 'minimize', app: null, heard: null, how: 'minimize' });
  assert.deepEqual(parseCommand('minimize it', { apps: APPS }), { kind: 'minimize', app: null, heard: null, how: 'minimize' });
  assert.deepEqual(parseCommand('minimize the stuff behind', { apps: APPS }), { kind: 'unknown', text: 'minimize the stuff behind' });
  // A near spelling is still the app when it's said bare, and an app's own window is the app.
  assert.deepEqual(parseCommand('minimize spotfy', { apps: NEAR }), { kind: 'minimize', app: 'Spotify', heard: 'spotfy', how: 'minimize' });
  assert.deepEqual(parseCommand('minimize the Messages window', { apps: NEAR }), { kind: 'minimize', app: 'Messages', heard: 'the messages window', how: 'minimize' });
  assert.deepEqual(parseCommand('minimize Maps', { apps: NEAR }), { kind: 'minimize', app: 'Maps', heard: 'maps', how: 'minimize' });
  // Ordinary words near an app's name are no name: "the screen stuff" isn't Screenshot, "my maps thing" isn't Maps.
  assert.equal(parseCommand('minimize the screen stuff', { apps: NEAR }).kind, 'unknown');
  assert.equal(parseCommand('minimize my other things', { apps: NEAR }).kind, 'unknown');
  // Other lead steps are as they were: a known open, then words for the assistant, stay one unknown sentence's.
  assert.deepEqual(parseSequence('Minimize Spotify and open Notes', { apps: APPS }), [
    { kind: 'minimize', app: 'Spotify', heard: 'spotify', how: 'minimize' },
    { kind: 'open', app: 'Notes', heard: 'notes' }
  ]);
});

const RUNNING = [
  { name: 'Code', pid: 41, bundleId: 'com.microsoft.VSCode', path: '/Applications/Visual Studio Code.app', active: true },
  { name: 'Spotify', pid: 42, bundleId: 'com.spotify.client', path: '/Applications/Spotify.app' },
  { name: 'Finder', pid: 847, bundleId: 'com.apple.finder', path: '/System/Library/CoreServices/Finder.app' },
  { name: 'Notes', pid: 43, bundleId: 'com.apple.Notes', path: '/System/Applications/Notes.app', hidden: true },
  // Jester: its own process, Jester.app by id, and by name.
  { name: 'Electron', pid: 500, bundleId: 'com.github.Electron', path: '/somewhere/Electron.app' },
  { name: 'Jester', pid: 501, bundleId: 'com.jester.desktop', path: '/x/app.noindex/Jester.app' },
  { name: 'Jester', pid: 502, bundleId: null, path: null }
];

function rig({ platform = 'darwin', assistant = null, canPost = true, finderWindow = true, hideFails = [], messages = null, scripts = null } = {}) {
  const calls = [];
  const runs = [];
  let front = { name: 'Code', pid: 41, bundleId: 'com.microsoft.VSCode' };
  const runner = createVoiceRunner({
    driver: {
      call: async (cmd, params) => {
        calls.push([cmd, params]);
        if (cmd === 'apps') return { apps: platform === 'darwin' ? RUNNING : [] };
        if (cmd === 'hideApp' && hideFails.includes(params.pid)) throw new Error('the app can’t be hidden');
        if (cmd === 'minimizeWindows') return { minimized: hideFails.includes(params.pid) ? 0 : 1, skipped: hideFails.includes(params.pid) ? [{ why: 'it has no minimize button' }] : [] };
        if (cmd === 'activateApp') front = RUNNING.find((app) => app.pid === params.pid);
        if (cmd === 'frontmost') return { app: front, ...(front.name !== 'Finder' || finderWindow ? { window: { title: 'Downloads' } } : {}) };
        return {};
      }
    },
    dispatch: async () => ({ ok: true, label: '', detail: '' }),
    canPost: () => canPost,
    onJester: () => undefined,
    run: async (file, args) => (runs.push([file, ...args]), ''),
    installed: () => (platform === 'darwin' ? [{ name: 'Spotify', path: '/Applications/Spotify.app' }, { name: 'Notes', path: '/System/Applications/Notes.app' }] : []),
    platform,
    wait: async () => undefined,
    assistant,
    messages,
    scripts,
    selfPid: 500
  });
  return { runner, calls, runs };
}
const did = (calls, cmd) => calls.filter(([name]) => name === cmd).map(([, params]) => params);

test('cleared: every app but Jester hidden, Finder brought forward and its windows put away, never asked', async () => {
  const { runner, calls } = rig();
  const { outcome } = await runner.run('Hide all my windows');
  assert.deepEqual(outcome, { ok: true, text: 'Cleared your screen: every window’s hidden' });
  // Code and Spotify; never Jester (its process, Jester.app, the name), Finder, or Notes, which was hidden already.
  assert.deepEqual(did(calls, 'hideApp'), [{ pid: 41 }, { pid: 42 }]);
  assert.deepEqual(did(calls, 'activateApp'), [{ pid: 847 }]);
  assert.deepEqual(did(calls, 'key'), [{ key: 'm', modifiers: ['cmd', 'alt'] }]);
  assert.equal(await runner.risky('Hide all my windows'), false);
  assert.equal(await runner.knows('Clear my screen'), true);
  // Not a quick thing: "again" right after isn't it once more.
  assert.equal(await runner.knows('again'), false);
});

test('cleared with Finder showing no window: no key pressed; without Accessibility, still hidden', async () => {
  const bare = rig({ finderWindow: false });
  await bare.runner.run('clear my screen');
  assert.deepEqual(did(bare.calls, 'key'), []);
  const unallowed = rig({ canPost: false });
  const { outcome } = await unallowed.runner.run('clear my screen');
  assert.equal(outcome.ok, true);
  assert.deepEqual(did(unallowed.calls, 'hideApp'), [{ pid: 41 }, { pid: 42 }]);
  assert.deepEqual(did(unallowed.calls, 'key'), []);
});

test('on Windows, hidden is Win+D', async () => {
  const { runner, calls } = rig({ platform: 'win32' });
  const { outcome } = await runner.run('Hide everything');
  assert.equal(outcome.ok, true);
  assert.deepEqual(did(calls, 'key'), [{ key: 'd', modifiers: ['win'] }]);
});

test('said with “hide”: windows hidden first, then the rest goes to the assistant on its own', async () => {
  const asked = [];
  let hiddenWhenAsked = null;
  const assistant = {
    ready: async () => true,
    running: false,
    cancel() {},
    run: async (goal, options) => {
      asked.push([goal, options]);
      hiddenWhenAsked = did(calls, 'hideApp').length;
      return { ok: true, text: 'Selected 5 documents.' };
    }
  };
  const { runner, calls } = rig({ assistant });
  assert.equal(await runner.knows(HIDE_SAID), false, 'the server’s brain has it, and hands the whole sentence back');
  const done = await runner.run(HIDE_SAID, { where: 'computer' });
  assert.equal(hiddenWhenAsked, 2, 'hidden before the assistant was asked');
  assert.deepEqual(did(calls, 'activateApp'), [{ pid: 847 }]);
  assert.equal(asked.length, 1);
  const [goal, options] = asked[0];
  // The user's words are the goal, the rest what it's taken to mean, and what's done already is said.
  assert.equal(goal, HIDE_SAID);
  assert.equal(options.meant, TAIL);
  assert.match(options.note, /Already done, before this: Cleared your screen/);
  assert.deepEqual(done.outcome, { ok: true, text: 'Cleared your screen: every window’s hidden · Selected 5 documents.' });
  assert.deepEqual(done.steps.map((step) => step.kind), ['minimize', 'unknown']);
});

test('the windows not put away: said, and the rest not done', async () => {
  const assistant = { ready: async () => true, running: false, cancel() {}, run: async () => assert.fail('nothing after a failed clear') };
  const { runner } = rig({ assistant, hideFails: [41, 42] });
  const { outcome } = await runner.run(HIDE_SAID);
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /None of your windows would hide, so I didn’t go on to “highlight all the documents/);
});

test('"hide Spotify" hides Spotify ("minimize Spotify" minimizes it: desktop-minimize-real)', async () => {
  const { runner, calls } = rig();
  const { outcome } = await runner.run('Hide Spotify');
  assert.deepEqual(outcome, { ok: true, text: 'Hid Spotify' });
  assert.deepEqual(did(calls, 'hideApp'), [{ pid: 42 }]);
  assert.deepEqual(did(calls, 'activateApp'), []);
});

const readyAssistant = (asked = []) => ({ ready: async () => true, running: false, cancel() {}, run: async (goal) => (asked.push(goal), { ok: true, text: 'Done.' }) });

test('nothing hidden when the rest couldn’t be done after: no Accessibility, or no model for actions', async () => {
  const unallowed = rig({ assistant: readyAssistant(), canPost: false });
  const first = await unallowed.runner.run(HIDE_SAID, { where: 'computer' });
  assert.deepEqual(first.outcome, { ok: false, text: 'Allow Accessibility in my Settings first.' });
  assert.deepEqual(did(unallowed.calls, 'hideApp'), []);
  assert.deepEqual(did(unallowed.calls, 'activateApp'), []);

  const modelless = rig({ assistant: { ...readyAssistant(), ready: async () => false } });
  const second = await modelless.runner.run(HIDE_SAID, { where: 'computer' });
  assert.equal(second.outcome.ok, false);
  assert.match(second.outcome.text, /^“highlight all the documents on my desktop on the right side” needs a model for actions: choose one in my Settings › Models\. Nothing was done\.$/);
  assert.deepEqual(did(modelless.calls, 'hideApp'), []);

  // No assistant at all: the rest isn't a command, so nothing's done.
  const none = rig();
  const third = await none.runner.run(HIDE_SAID);
  assert.equal(third.outcome.ok, false);
  assert.deepEqual(did(none.calls, 'hideApp'), []);
});

test('overheard, the rest is judged as said alone: a text after the windows asks first, as it would on its own', async () => {
  const sent = [];
  const messages = { ready: () => true, run: async (intent) => (sent.push(intent), { ok: true, said: 'Sent.' }) };
  const { runner } = rig({ assistant: readyAssistant(), messages });
  assert.equal(await runner.risky('send a message to mom saying hi'), true);
  assert.equal(await runner.risky('minimize all my windows and send a message to mom saying hi'), true);
  assert.equal(await runner.risky('hide all my windows and send a message to mom saying hi'), true);
  // The windows and words for the assistant: the assistant asks for itself, as before.
  assert.equal(await runner.risky(HIDE_SAID), false);
  // Said to him, it's still done: the windows, then the text through Messages, which asks by its own setting.
  const done = await runner.run('hide all my windows and send a message to mom saying hi');
  assert.deepEqual(sent.map((intent) => intent.op), ['send']);
  assert.equal(done.outcome.text, 'Cleared your screen: every window’s hidden · Sent.');
});

test('a script with “Ask first” on after the windows: asked, as it would be on its own', async () => {
  const steps = [{ id: 'door', ask: true }];
  const scripts = {
    match: (words) => (/^unlock the front door\.?$/i.test(words) ? { steps } : null),
    mentions: () => false,
    asksFirst: (found) => found.some((step) => step.ask),
    runAll: async () => ({ ok: true, text: 'Unlocked' })
  };
  const { runner } = rig({ assistant: readyAssistant(), scripts });
  assert.deepEqual(await runner.scriptsAsk('unlock the front door'), steps);
  assert.deepEqual(await runner.scriptsAsk('minimize all my windows and unlock the front door'), steps);
  assert.equal(await runner.scriptsAsk('minimize all my windows'), null);
});
