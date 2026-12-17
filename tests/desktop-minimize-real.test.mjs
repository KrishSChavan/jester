import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, parseSequence } from '../desktop/src/main/voice-commands.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';

// 2026-12-17: "minimize" had only ever hidden apps, and the server's brain reworded the user's "clear my screen and
// then highlight…" into "Clear the screen by minimizing or hiding open windows so the desktop is visible, then
// select…", one sentence the task model made up a way to do. Now the user's own verb decides: "minimize" puts
// windows in the Dock (driver minimizeWindows), "hide" and "clear" hide apps, as before.
const APPS = ['Spotify', 'Finder', 'Notes', 'Google Chrome', 'Visual Studio Code', 'Messages', 'Terminal', 'Pages', 'Jester'];
const MIN_ALL = { kind: 'minimize', all: true, how: 'minimize' };
const HIDE_ALL = { kind: 'minimize', all: true, how: 'hide' };

test('the verb says how: "minimize" to the Dock, "hide" and "clear" hidden', () => {
  for (const said of ['minimize all my windows', 'Minimize all of my windows.', 'minimise everything', 'minimize the apps', 'minimize the screen', 'minimize all windows on my screen', 'minimize every window']) {
    assert.deepEqual(parseCommand(said, { apps: APPS }), MIN_ALL, said);
  }
  for (const said of ['hide all my windows', 'hide everything', 'clear my screen', 'Clear the screen.', 'clear off my desktop', 'put away all my windows']) {
    assert.deepEqual(parseCommand(said, { apps: APPS }), HIDE_ALL, said);
  }
  assert.deepEqual(parseCommand('Minimize Spotify', { apps: APPS }), { kind: 'minimize', app: 'Spotify', heard: 'spotify', how: 'minimize' });
  assert.deepEqual(parseCommand('minimize the Messages window', { apps: APPS }), { kind: 'minimize', app: 'Messages', heard: 'the messages window', how: 'minimize' });
  assert.deepEqual(parseCommand('Hide Spotify', { apps: APPS }), { kind: 'minimize', app: 'Spotify', heard: 'spotify', how: 'hide' });
  // The window in front: ⌘M, as before.
  for (const said of ['minimize this window', 'minimize this', 'minimize', 'minimize it']) {
    assert.deepEqual(parseCommand(said, { apps: APPS }), { kind: 'minimize', app: null, heard: null, how: 'minimize' }, said);
  }
  // "Hide" with no app's name is something else, for the assistant.
  assert.deepEqual(parseCommand('hide the stuff behind', { apps: APPS }), { kind: 'unknown', text: 'hide the stuff behind' });
  assert.equal(parseCommand('hide my files', { apps: APPS }).kind, 'unknown');
  // "Show me the desktop" is still the Mac's own Show Desktop, which saying it again undoes.
  assert.deepEqual(parseCommand('show me the desktop', { apps: APPS }), { kind: 'action', action: 'SHOW_DESKTOP' });
  // Cut off from the rest either way.
  assert.deepEqual(parseSequence('minimize all my windows and highlight the files on the right', { apps: APPS }), [MIN_ALL, { kind: 'unknown', text: 'highlight the files on the right' }]);
  assert.deepEqual(parseSequence('clear my screen and then highlight the files on the right', { apps: APPS }), [HIDE_ALL, { kind: 'unknown', text: 'highlight the files on the right' }]);
});

const RUNNING = [
  { name: 'Code', pid: 41, bundleId: 'com.microsoft.VSCode', path: '/Applications/Visual Studio Code.app', active: true },
  { name: 'Spotify', pid: 42, bundleId: 'com.spotify.client', path: '/Applications/Spotify.app' },
  { name: 'Finder', pid: 847, bundleId: 'com.apple.finder', path: '/System/Library/CoreServices/Finder.app' },
  { name: 'Notes', pid: 43, bundleId: 'com.apple.Notes', path: '/System/Applications/Notes.app', hidden: true },
  { name: 'Google Chrome', pid: 44, bundleId: 'com.google.Chrome', path: '/Applications/Google Chrome.app' },
  // Jester: its own process, Jester.app by id, and by name.
  { name: 'Electron', pid: 500, bundleId: 'com.github.Electron', path: '/somewhere/Electron.app' },
  { name: 'Jester', pid: 501, bundleId: 'com.jester.desktop', path: '/x/app.noindex/Jester.app' },
  { name: 'Jester', pid: 502, bundleId: null, path: null }
];
const JESTER = [500, 501, 502];

/**
 * `windows`: what minimizeWindows answers for each pid (default one window minimized); a list, one answer a call.
 * `running`: the apps running, each a copy, so activating a hidden one shows it, as on a Mac.
 */
function rig({ platform = 'darwin', canPost = true, windows = {}, assistant = null, running = RUNNING } = {}) {
  const calls = [];
  running = running.map((app) => ({ ...app }));
  const runner = createVoiceRunner({
    driver: {
      call: async (cmd, params) => {
        calls.push([cmd, params]);
        if (cmd === 'apps') return { apps: running.map((app) => ({ ...app })) };
        if (cmd === 'activateApp') for (const app of running) if (app.pid === params.pid) app.hidden = false;
        if (cmd === 'minimizeWindows') {
          const given = windows[params.pid];
          const answer = (Array.isArray(given) ? given.shift() : given) ?? { minimized: 1, skipped: [] };
          if (answer instanceof Error) throw answer;
          return answer;
        }
        if (cmd === 'frontmost') return { app: RUNNING[0], window: { title: 'x' } };
        return {};
      }
    },
    dispatch: async () => ({ ok: true, label: '', detail: '' }),
    canPost: () => canPost,
    onJester: () => undefined,
    run: async () => '',
    installed: () => [
      { name: 'Spotify', path: '/Applications/Spotify.app' },
      { name: 'iTerm', path: '/Applications/iTerm.app' },
      { name: 'Hidden Bar', path: '/Applications/Hidden Bar.app' },
      { name: 'Notes', path: '/System/Applications/Notes.app' },
      { name: 'Google Chrome', path: '/Applications/Google Chrome.app' },
      { name: 'Pages', path: '/Applications/Pages.app' },
      { name: 'Jester', path: '/x/app.noindex/Jester.app' }
    ],
    platform,
    wait: async () => undefined,
    assistant,
    selfPid: 500
  });
  return { runner, calls };
}
const did = (calls, cmd) => calls.filter(([name]) => name === cmd).map(([, params]) => params);
const order = (calls) => calls.filter(([name]) => ['minimizeWindows', 'hideApp', 'activateApp', 'key'].includes(name)).map(([name, params]) => `${name}:${params.pid ?? params.key}`);

test('"minimize all my windows": every app’s but Jester’s to the Dock, Finder brought forward, then its own; nothing hidden', async () => {
  const { runner, calls } = rig({ windows: { 41: { minimized: 2, skipped: [] }, 847: { minimized: 1, skipped: [] } } });
  const { outcome } = await runner.run('Minimize all my windows');
  assert.deepEqual(outcome, { ok: true, text: 'Minimized 5 windows to the Dock' });
  // Code, Spotify, Chrome; never Jester (process, Jester.app, the name) or Notes, hidden already. Finder's after it's
  // in front: activating it would bring a window of its back out of the Dock.
  assert.deepEqual(order(calls), ['minimizeWindows:41', 'minimizeWindows:42', 'minimizeWindows:44', 'activateApp:847', 'minimizeWindows:847']);
  for (const pid of JESTER) assert.ok(!did(calls, 'minimizeWindows').some((params) => params.pid === pid), `Jester ${pid} stays`);
  assert.deepEqual(did(calls, 'hideApp'), []);
  assert.deepEqual(did(calls, 'key'), [], 'no ⌥⌘M: Finder’s windows are minimized directly');
  assert.equal(await runner.risky('Minimize all my windows'), false);
});

test('a window that won’t go to the Dock: its app hidden instead and said; Finder never hidden; none at all said', async () => {
  const full = { minimized: 0, skipped: [{ app: 'Google Chrome', pid: 44, title: 'Hulu', why: 'it’s full screen' }] };
  const { runner, calls } = rig({ windows: { 44: full, 847: { minimized: 0, skipped: [{ app: 'Finder', why: 'it’s full screen' }] } } });
  const { outcome } = await runner.run('minimize everything');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.text, 'Minimized 2 windows to the Dock; Google Chrome (it’s full screen) wouldn’t minimize, so I hid it; Finder (it’s full screen) stayed on screen');
  assert.deepEqual(did(calls, 'hideApp'), [{ pid: 44 }]);

  const stuck = { minimized: 0, skipped: [{ why: 'it has no minimize button' }] };
  const none = rig({ windows: { 41: stuck, 42: new Error('jester-driver: "minimizeWindows" timed out'), 44: { minimized: 0, skipped: [] }, 847: { minimized: 0, skipped: [] } } });
  const nothing = await none.runner.run('minimize all my windows');
  // Hidden instead, so the screen is still cleared.
  assert.equal(nothing.outcome.ok, true);
  assert.equal(nothing.outcome.text, 'Code (it has no minimize button), Spotify (it isn’t answering) wouldn’t minimize, so I hid them');

  const empty = rig({ windows: { 41: { minimized: 0, skipped: [] }, 42: { minimized: 0, skipped: [] }, 44: { minimized: 0, skipped: [] }, 847: { minimized: 0, skipped: [] } } });
  assert.deepEqual((await empty.runner.run('minimize all my windows')).outcome, { ok: true, text: 'There were no windows open to minimize' });
});

test('without Accessibility, "minimize all" says so and does nothing; "hide everything" still hides', async () => {
  const { runner, calls } = rig({ canPost: false });
  const { outcome } = await runner.run('minimize all my windows');
  assert.deepEqual(outcome, { ok: false, text: 'Allow Accessibility in my Settings first.' });
  assert.deepEqual(order(calls), []);
  const hidden = await runner.run('hide everything');
  assert.equal(hidden.outcome.ok, true);
  assert.deepEqual(did(calls, 'hideApp'), [{ pid: 41 }, { pid: 42 }, { pid: 44 }]);
  assert.deepEqual(did(calls, 'minimizeWindows'), []);
});

test('"minimize Spotify" minimizes its windows, never hides it; an app not open is said', async () => {
  const { runner, calls } = rig();
  assert.deepEqual((await runner.run('Minimize Spotify')).outcome, { ok: true, text: 'Minimized Spotify' });
  assert.deepEqual(did(calls, 'minimizeWindows'), [{ pid: 42 }]);
  assert.deepEqual(did(calls, 'hideApp'), []);
  assert.deepEqual(did(calls, 'activateApp'), []);
  assert.deepEqual((await runner.run('minimize Pages')).outcome, { ok: false, text: 'Pages isn’t open.' });
  assert.deepEqual((await runner.run('hide Spotify')).outcome, { ok: true, text: 'Hid Spotify' });
  // Never Jester itself.
  assert.deepEqual((await runner.run('minimize Jester')).outcome, { ok: false, text: 'I can’t put myself away: say “go to sleep” to pause me.' });
  assert.deepEqual(did(calls, 'hideApp'), [{ pid: 42 }]);

  const full = rig({ windows: { 42: { minimized: 0, skipped: [{ why: 'it’s full screen' }] } } });
  assert.deepEqual((await full.runner.run('minimize spotify')).outcome, { ok: false, text: 'Spotify’s window wouldn’t minimize: it’s full screen.' });
  const two = rig({ windows: { 42: { minimized: 2, skipped: [] } } });
  assert.deepEqual((await two.runner.run('minimize spotify')).outcome, { ok: true, text: 'Minimized Spotify (2 windows)' });
});

test('"minimize this window" is still ⌘M on the window in front', async () => {
  const { runner, calls } = rig();
  const { outcome } = await runner.run('minimize this window');
  assert.equal(outcome.ok, true);
  assert.deepEqual(did(calls, 'key'), [{ key: 'm', modifiers: ['cmd'] }]);
  assert.deepEqual(did(calls, 'minimizeWindows'), []);
});

test('on Windows, "minimize all" minimizes each app’s windows to the taskbar; "hide everything" is Win+D', async () => {
  const { runner, calls } = rig({ platform: 'win32' });
  const { outcome } = await runner.run('minimize all my windows');
  assert.deepEqual(outcome, { ok: true, text: 'Minimized 4 windows to the taskbar' });
  assert.deepEqual(did(calls, 'minimizeWindows'), [{ pid: 41 }, { pid: 42 }, { pid: 847 }, { pid: 44 }]);
  assert.deepEqual(did(calls, 'activateApp'), []);
  await runner.run('hide everything');
  assert.deepEqual(did(calls, 'key'), [{ key: 'd', modifiers: ['win'] }]);
});

const USER = 'minimize all my windows and highlight the files on the right';
const REWRITE = 'Clear the screen by minimizing or hiding open windows so the desktop is visible, then select the files on the right side of the desktop.';

function asking(calls) {
  const asked = [];
  return {
    asked,
    assistant: {
      ready: async () => true,
      running: false,
      cancel() {},
      run: async (goal, options) => {
        asked.push({ goal, options, before: order(calls()).length });
        return { ok: true, text: 'Selected 3 files.' };
      }
    }
  };
}

test('the brain’s rewrite: the user’s own "minimize" decides, and the rest goes on, as the brain put it', async () => {
  let calls = [];
  const { asked, assistant } = asking(() => calls);
  const made = rig({ assistant });
  calls = made.calls;
  const done = await made.runner.run(REWRITE, { talking: true, said: USER, where: 'computer' });
  assert.deepEqual(did(calls, 'hideApp'), [], 'minimized, never hidden');
  assert.deepEqual(did(calls, 'minimizeWindows').map((params) => params.pid), [41, 42, 44, 847]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].before, 5, 'the windows were put away before the assistant was asked');
  assert.equal(asked[0].goal, USER);
  assert.equal(asked[0].options.meant, 'select the files on the right side of the desktop.');
  assert.match(asked[0].options.note, /Already done, before this: Minimized 4 windows to the Dock/);
  assert.deepEqual(done.outcome, { ok: true, text: 'Minimized 4 windows to the Dock · Selected 3 files.' });
});

test('the brain’s rewrite of "clear my screen…": hidden, as they said', async () => {
  let calls = [];
  const { asked, assistant } = asking(() => calls);
  const made = rig({ assistant });
  calls = made.calls;
  await made.runner.run(REWRITE, { talking: true, said: 'clear my screen and then highlight the files on the right', where: 'computer' });
  assert.deepEqual(did(calls, 'hideApp'), [{ pid: 41 }, { pid: 42 }, { pid: 44 }]);
  assert.deepEqual(did(calls, 'minimizeWindows'), []);
  assert.equal(asked[0].options.meant, 'select the files on the right side of the desktop.');
});

test('the brain’s words that don’t carry the rest: only the windows here, the rest left to its own call', async () => {
  let calls = [];
  const { asked, assistant } = asking(() => calls);
  const made = rig({ assistant });
  calls = made.calls;
  // The brain split it into two use_computer calls: this one only the windows, the next the files.
  const first = await made.runner.run('Clear the screen by minimizing all open windows so the desktop is visible.', { talking: true, said: USER, where: 'computer' });
  assert.equal(first.outcome.text, 'Minimized 4 windows to the Dock');
  assert.equal(asked.length, 0, 'the rest isn’t done twice');
  const second = await made.runner.run('Select the files on the right side of the desktop.', { talking: true, said: USER, where: 'computer' });
  assert.equal(asked.length, 1);
  assert.equal(did(calls, 'minimizeWindows').length, 4, 'nothing minimized again');
  assert.equal(second.outcome.ok, true);

  // Their words were only the windows: those, whatever the brain added.
  const alone = rig({ assistant });
  await alone.runner.run('Clear the screen by hiding all windows', { talking: true, said: 'minimize all my windows', where: 'computer' });
  assert.deepEqual(did(alone.calls, 'hideApp'), []);
  assert.equal(did(alone.calls, 'minimizeWindows').length, 4);
  assert.equal(asked.length, 1);
});

test('the brain’s words that keep the rest uncut: the user’s rest goes on', async () => {
  let calls = [];
  const { asked, assistant } = asking(() => calls);
  const made = rig({ assistant });
  calls = made.calls;
  await made.runner.run('Highlight the files on the right side of the desktop after minimizing every open window.', { talking: true, said: USER, where: 'computer' });
  assert.equal(did(calls, 'minimizeWindows').length, 4);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].options.meant, 'highlight the files on the right');
});

// Review fixes, 2026-12-17.

test('"hide" names an app, never a near miss of "it" or of files', () => {
  const apps = [...APPS, 'iTerm', 'Hidden Bar'];
  assert.equal(parseSequence('hide it', { apps })[0].kind, 'unknown');
  assert.equal(parseSequence('hide hidden files', { apps })[0].kind, 'unknown');
  assert.equal(parseCommand('hide that', { apps }).kind, 'unknown');
  assert.deepEqual(parseCommand('hide iTerm', { apps }), { kind: 'minimize', app: 'iTerm', heard: 'iterm', how: 'hide' });
  assert.deepEqual(parseCommand('hide spotfy', { apps }), { kind: 'minimize', app: 'Spotify', heard: 'spotfy', how: 'hide' }, 'one word, near enough');
  assert.equal(parseCommand('hide my desktop files', { apps }).kind, 'unknown');
});

test('a later call of the same turn is the conversation’s own: never the windows again, never its words dropped', async () => {
  let calls = [];
  const { asked, assistant } = asking(() => calls);
  const made = rig({ assistant });
  calls = made.calls;
  // A window only named: nothing put away, the whole for the assistant as the brain put it.
  await made.runner.run('Open a new Finder window and select the files on the right side in it', { talking: true, said: USER, where: 'computer' });
  assert.deepEqual(order(calls), []);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].options.meant ?? asked[0].goal, 'Open a new Finder window and select the files on the right side in it');

  // The first call puts them away; a check after it ("now that the windows are minimized") and a second try are its own.
  await made.runner.run(REWRITE, { talking: true, said: USER, where: 'computer' });
  assert.equal(did(calls, 'minimizeWindows').length, 4);
  await made.runner.run('Select the files on the right side of the desktop now that the windows are minimized.', { talking: true, said: USER, where: 'computer' });
  await made.runner.run('Clear the screen by minimizing all open windows, then select the files on the right side of the desktop.', { talking: true, said: USER, where: 'computer' });
  assert.equal(did(calls, 'minimizeWindows').length, 4, 'never minimized again');
  assert.equal(did(calls, 'activateApp').length, 1);
  assert.equal(asked.length, 4);

  // After the cleared part, all of what the brain asked, a window named in it or not.
  const next = asking(() => fresh.calls);
  const fresh = rig({ assistant: next.assistant });
  await fresh.runner.run('Minimize all open windows, then open a new Finder window and select the files on the right side in it.', { talking: true, said: USER, where: 'computer' });
  assert.equal(did(fresh.calls, 'minimizeWindows').length, 4);
  assert.equal(next.asked[0].options.meant, 'open a new Finder window and select the files on the right side in it.');
});

test('their verb kept when the rest is a command the matcher knows', async () => {
  const { runner, calls } = rig();
  const { outcome } = await runner.run('Hide all open windows, then open Notes.', { talking: true, said: 'minimize all my windows and open Notes', where: 'computer' });
  assert.deepEqual(did(calls, 'hideApp'), [], 'minimized, never hidden');
  assert.deepEqual(did(calls, 'minimizeWindows').map((params) => params.pid), [41, 42, 44, 847]);
  assert.match(outcome.text, /^Minimized 4 windows to the Dock/);

  const hide = rig();
  await hide.runner.run('Minimize Spotify.', { talking: true, said: 'hide Spotify', where: 'computer' });
  assert.deepEqual(did(hide.calls, 'hideApp'), [{ pid: 42 }]);
  assert.deepEqual(did(hide.calls, 'minimizeWindows'), []);
});

test('the window the brain worked out is the one minimized, not whatever’s in front', async () => {
  const { runner, calls } = rig();
  const { outcome } = await runner.run('Minimize the Spotify window', { talking: true, said: 'minimize this window', where: 'computer' });
  assert.deepEqual(outcome, { ok: true, text: 'Minimized Spotify' });
  assert.deepEqual(did(calls, 'minimizeWindows'), [{ pid: 42 }]);
  assert.deepEqual(did(calls, 'key'), []);
});

test('Finder hidden before "minimize all my windows": shown by coming forward, so its windows are minimized too', async () => {
  const running = RUNNING.map((app) => (app.pid === 847 ? { ...app, hidden: true } : app));
  const { runner, calls } = rig({ running });
  await runner.run('minimize all my windows');
  assert.deepEqual(order(calls), ['minimizeWindows:41', 'minimizeWindows:42', 'minimizeWindows:44', 'activateApp:847', 'minimizeWindows:847']);
});

test('an app slow with many windows is asked again while it gets through them; one stuck is hidden', async () => {
  const { runner, calls } = rig({
    windows: {
      44: [{ minimized: 4, skipped: [], unfinished: true }, { minimized: 5, skipped: [{ why: 'it’s full screen' }], unfinished: true }, { minimized: 1, skipped: [{ why: 'it’s full screen' }] }],
      42: [{ minimized: 1, skipped: [], unfinished: true }, { minimized: 0, skipped: [], unfinished: true }]
    }
  });
  const { outcome } = await runner.run('minimize all my windows');
  assert.deepEqual(did(calls, 'minimizeWindows').map((params) => params.pid), [41, 42, 42, 44, 44, 44, 847]);
  assert.deepEqual(did(calls, 'hideApp'), [{ pid: 42 }, { pid: 44 }]);
  assert.equal(outcome.text, 'Minimized 13 windows to the Dock; Spotify (it was slow to answer), Google Chrome (it’s full screen) wouldn’t minimize, so I hid them');
});
