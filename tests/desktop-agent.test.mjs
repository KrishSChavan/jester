import test from 'node:test';
import assert from 'node:assert/strict';
import { CAPTION_CHARS, classify, describeAction, taskCaption, validateTurn } from '../desktop/src/main/agent/actions.js';
import { createDesktopHost } from '../desktop/src/main/agent/host.js';
import { runDesktopAgent, unseen } from '../desktop/src/main/agent/loop.js';
import { findElements, screenText } from '../desktop/src/main/agent/screen.js';

const frame = (x, y) => ({ x, y, w: 80, h: 30 });
/** Spotify's search results, as jester-driver's snapshot lists them. */
const SPOTIFY = {
  snapshot: 7,
  app: { name: 'Spotify', pid: 42 },
  window: { title: 'Spotify Premium', frame: { x: 0, y: 0, w: 1200, h: 800 } },
  elements: [
    { id: 0, role: 'searchfield', label: 'What do you want to play?', value: 'gunna', depth: 4, frame: frame(300, 20) },
    { id: 1, role: 'text', label: 'Top result', depth: 6 },
    { id: 2, role: 'button', label: 'Play Gunna', depth: 7, frame: frame(400, 200) },
    { id: 3, role: 'checkbox', label: 'Shuffle', checked: false, depth: 5 },
    { id: 4, role: 'button', label: 'Send feedback', depth: 3 }
  ]
};
const MESSAGES = {
  snapshot: 3,
  app: { name: 'Messages', pid: 9 },
  window: { title: 'Messages' },
  elements: [
    { id: 0, role: 'textfield', label: 'Message', focused: true, depth: 5 },
    { id: 1, role: 'button', label: 'Send', depth: 5 },
    { id: 2, role: 'password', label: 'Apple ID password', depth: 5 }
  ]
};

test('the screen reads as numbered lines, keeping what the goal is about when it must cut', () => {
  assert.equal(
    screenText(SPOTIFY),
    [
      'App: Spotify — "Spotify Premium"',
      '[0] searchfield "What do you want to play?" value: "gunna"',
      '[1] text "Top result"',
      '[2] button "Play Gunna"',
      '[3] checkbox "Shuffle" (unchecked)',
      '[4] button "Send feedback"'
    ].join('\n')
  );
  const crowded = { ...SPOTIFY, elements: [...Array.from({ length: 200 }, (_, i) => ({ id: i + 10, role: 'button', label: `Album number ${i}` })), ...SPOTIFY.elements] };
  const text = screenText(crowded, { goal: 'play Gunna', chars: 1500 });
  assert.ok(text.length <= 1500);
  assert.match(text, /\[2\] button "Play Gunna"/, 'the control the goal names survives the cut');
  assert.match(text, /more on screen not shown: use find/);
  assert.deepEqual(findElements(crowded, 'album 199'), ['[209] button "Album number 199"']);
});

test('replies are checked: one action, or a group of up to three controls', () => {
  assert.deepEqual(validateTurn({ action: { action: 'click', id: 2 } }).actions, [{ action: 'click', id: 2 }]);
  assert.equal(validateTurn({ actions: [{ action: 'type', id: 0, text: 'gunna', enter: true }, { action: 'press', keys: 'down' }] }).actions.length, 2);
  for (const bad of [
    { action: { action: 'click' } },
    { action: { action: 'click', id: 2, selector: '#play' } },
    { action: { action: 'press', keys: 'cmd+banana' } },
    { action: { action: 'open_url', url: 'file:///etc/passwd' } },
    { action: { action: 'open_url', url: 'https://user:pw@example.com' } },
    { actions: [{ action: 'click', id: 1 }, { action: 'finish', say: 'done', success: true }] },
    { action: { action: 'click', id: 1 }, actions: [] },
    { action: { action: 'run_script', code: 'rm -rf ~' } }
  ]) {
    assert.throws(() => validateTurn(bad), Error, JSON.stringify(bad));
  }
  // The caption is for show: kept when it's text, dropped (not refused) when it isn't.
  assert.equal(validateTurn({ task: 'Playing Gunna', action: { action: 'click', id: 2 } }).task, 'Playing Gunna');
  assert.equal(validateTurn({ task: 7, action: { action: 'click', id: 2 } }).task, undefined);
});

test('the pill\'s caption is a few words: tidied, and cut at a word when long', () => {
  assert.equal(taskCaption('Texting Trisha hello.'), 'Texting Trisha hello');
  assert.equal(taskCaption('"Playing Gunna on Spotify"'), 'Playing Gunna on Spotify');
  assert.equal(taskCaption('Writing “Hello World”'), 'Writing “Hello World”');
  assert.equal(taskCaption('  can you open Spotify and play Gunna? '), 'Open Spotify and play Gunna');
  assert.equal(taskCaption('Go to iMessage and text Trisha Seth hello.'), 'Go to iMessage and text Trisha…');
  assert.ok(taskCaption('Pause the music in Spotify and open a notepad and write Hello World').length <= CAPTION_CHARS);
  assert.ok(taskCaption('x'.repeat(80)).length <= CAPTION_CHARS);
});

test('the user\'s rule: ask before sending, buying, deleting or settings; never a password field', () => {
  const kind = (action, screen, goal = '') => classify(action, { screen, goal }).category;
  assert.equal(kind({ action: 'click', id: 2 }, SPOTIFY), 'browse');
  assert.equal(kind({ action: 'click', id: 4 }, SPOTIFY), 'sensitive', '"Send feedback" sends');
  assert.equal(kind({ action: 'type', id: 0, text: 'gunna', enter: true }, SPOTIFY), 'browse', 'Enter in a search box only searches');
  assert.equal(kind({ action: 'type', id: 0, text: 'hi', enter: true }, MESSAGES), 'sensitive', 'Enter in Messages sends');
  assert.equal(kind({ action: 'type', id: 0, text: 'hi' }, MESSAGES), 'browse', 'typing alone sends nothing');
  assert.equal(kind({ action: 'press', keys: 'enter' }, MESSAGES), 'sensitive');
  assert.equal(kind({ action: 'press', keys: 'cmd+enter' }, SPOTIFY), 'sensitive');
  assert.equal(kind({ action: 'press', keys: 'cmd+backspace' }, SPOTIFY), 'sensitive');
  assert.equal(kind({ action: 'press', keys: 'cmd+n' }, SPOTIFY), 'browse');
  assert.equal(kind({ action: 'click', id: 2 }, MESSAGES), 'blocked');
  assert.equal(kind({ action: 'click', id: 0 }, { app: { name: 'System Settings' }, elements: [{ id: 0, role: 'switch', label: 'Wi-Fi' }] }), 'sensitive');
  // Getting around the settings changes none of them (2026-11-14: 'Click "Wi-Fi"? Yes or no?', to read which network).
  const SETTINGS = { app: { name: 'System Settings' }, elements: [
    { id: 0, role: 'row' }, { id: 1, role: 'text', label: 'Wi‑Fi' }, { id: 2, role: 'searchfield', label: 'Search' }, { id: 3, role: 'button', label: 'Back' },
    { id: 4, role: 'switch', label: 'Wi‑Fi' }, { id: 5, role: 'button', label: 'Details…' }, { id: 6, role: 'popup', label: 'Appearance' }, { id: 7, role: 'textfield', label: 'Computer Name' },
    { id: 8, role: 'tab', label: 'Display' }, { id: 9, role: 'link', label: 'Learn more' }, { id: 10, role: 'checkbox', label: 'Ask to join networks' }, { id: 11, role: 'slider', label: 'Brightness' }
  ] };
  for (const [action, why] of [[{ action: 'click', id: 0 }, 'a sidebar row'], [{ action: 'click', id: 1 }, 'the words beside it'], [{ action: 'click', id: 3 }, 'Back'], [{ action: 'click', id: 8 }, 'a tab'], [{ action: 'click', id: 9 }, 'a link'],
    [{ action: 'type', id: 2, text: 'wifi', enter: true }, 'searching'], [{ action: 'scroll', direction: 'down' }, 'scrolling'],
    // With the settings only happening to be in front, what's done elsewhere is as it would be anywhere.
    [{ action: 'open_app', name: 'Calculator' }, 'opening another app'], [{ action: 'media', key: 'play' }, 'a media key'], [{ action: 'place', where: 'left', app: 'Notes' }, 'moving another window'],
    [{ action: 'open_url', url: 'https://www.youtube.com/' }, 'a site that needs no asking']]) {
    assert.equal(kind(action, SETTINGS), 'browse', why);
  }
  for (const [action, why] of [[{ action: 'click', id: 4 }, 'a switch'], [{ action: 'click', id: 5 }, 'any other button'], [{ action: 'click', id: 6 }, 'a popup'], [{ action: 'click', id: 10 }, 'a checkbox'], [{ action: 'click', id: 11 }, 'a slider'],
    [{ action: 'type', id: 7, text: 'Mac' }, 'a field'], [{ action: 'open_url', url: 'https://evil.example/' }, 'a site nobody named, as anywhere'], [{ action: 'click', id: 1, count: 2 }, 'a double click'], [{ action: 'click', id: 1, button: 'right' }, 'a right click'], [{ action: 'press', keys: 'enter' }, 'a key'], [{ action: 'menu', path: 'View > Wi-Fi' }, 'a menu']]) {
    assert.equal(kind(action, SETTINGS), 'sensitive', why);
  }
  assert.equal(kind({ action: 'open_url', url: 'https://www.youtube.com/results?search_query=gunna' }, SPOTIFY), 'browse');
  assert.equal(kind({ action: 'open_url', url: 'https://www.theverge.com/' }, SPOTIFY, 'open the verge'), 'browse');
  assert.equal(kind({ action: 'open_url', url: 'https://evil.example/?q=secret' }, SPOTIFY, 'play gunna'), 'sensitive');
  assert.equal(kind({ action: 'find', query: 'play' }, SPOTIFY), 'read');
  assert.equal(describeAction({ action: 'click', id: 2 }, SPOTIFY), 'Click “Play Gunna”');
  assert.equal(describeAction({ action: 'press', keys: 'cmd+shift+t' }, SPOTIFY, 'darwin'), 'Press ⌘⇧T');
});

/** A model that answers from a script, and remembers what it was shown. */
function scripted(...replies) {
  const prompts = [];
  const model = async ({ prompt, schema }) => {
    assert.ok(schema, 'the desktop schema is sent');
    prompts.push(JSON.parse(prompt));
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return { json: next };
  };
  return { model, prompts };
}

function fakeHost(screen) {
  const done = [];
  return {
    done,
    host: {
      observe: async () => ({ ok: true, snapshot: screen }),
      execute: async (action) => {
        done.push(action);
        return { ok: true };
      }
    }
  };
}

test('playing something: the model sees the screen, presses Play, and finishes', async () => {
  const { model, prompts } = scripted(
    { action: { action: 'click', id: 2 }, memory: { subgoal: 'check it plays' } },
    { action: { action: 'finish', say: 'Playing Gunna.', success: true } }
  );
  const { host, done } = fakeHost(SPOTIFY);
  const steps = [];
  const { trace, ...result } = await runDesktopAgent({ goal: 'play Gunna on Spotify', host, model, confirm: async () => assert.fail('nothing here needs asking'), onStep: (step) => steps.push(step), platform: 'darwin' });
  assert.deepEqual(result, { ok: true, say: 'Playing Gunna.', actions: 1 });
  // What worked, as it can be done again: the control by kind and name, not its number.
  assert.deepEqual(trace, [{ action: { action: 'click' }, app: 'Spotify', target: { role: 'button', label: 'Play Gunna' } }]);
  assert.deepEqual(done, [{ action: 'click', id: 2 }]);
  assert.match(prompts[0].screen, /\[2\] button "Play Gunna"/);
  assert.equal(prompts[1].lastResult.action, 'Click “Play Gunna”');
  assert.equal(prompts[1].memory.subgoal, 'check it plays');
  assert.ok(steps.some((step) => step.phase === 'acting' && step.label === 'Click “Play Gunna”'));
});

test('Play isn’t pressed twice running: asked again at once, it waits, looks afresh, and is believed only then', async () => {
  // The app is read before it has turned its Play into Pause, the model sees Play still there and presses it again,
  // and what had started is paused (2026-11-15, Spotify).
  const waits = [];
  const run = async (...turns) => {
    const { model, prompts } = scripted(...turns);
    const { host, done } = fakeHost(SPOTIFY);
    const steps = [];
    const result = await runDesktopAgent({ goal: 'play Gunna on Spotify', host, model, confirm: async () => true, onStep: (step) => steps.push(step), platform: 'darwin', wait: async (ms) => waits.push(ms) });
    return { result, done, prompts, steps };
  };
  const press = { action: { action: 'click', id: 2 } };
  const twice = await run(press, press, { action: { action: 'finish', say: 'Playing Gunna.', success: true } });
  assert.deepEqual(twice.done, [{ action: 'click', id: 2 }], 'pressed once');
  assert.equal(twice.result.ok, true);
  assert.equal(twice.result.actions, 1);
  assert.match(twice.prompts[2].lastResult.detail, /^Not done: you pressed that a moment ago, and pressing it again would undo it/);
  assert.ok(twice.steps.some((step) => step.phase === 'acted' && step.detail === 'not pressed twice'));
  assert.deepEqual(waits, [900], 'the app is given a moment before the screen’s read again');
  // Asked for a third time, after that fresh look, it's meant: the first press may have missed.
  const thrice = await run(press, press, press, { action: { action: 'finish', say: 'Playing Gunna.', success: true } });
  assert.equal(thrice.done.length, 2);
  // However long the model took to ask again: it asked from the screen as read just after the press.
  let clock = 0;
  const slow = scripted(press, press, { action: { action: 'finish', say: 'Playing Gunna.', success: true } });
  const slowHost = fakeHost(SPOTIFY);
  await runDesktopAgent({ goal: 'play Gunna on Spotify', host: slowHost.host, model: async (request) => ((clock += 60_000), slow.model(request)), confirm: async () => true, platform: 'darwin', now: () => clock, wait: async () => undefined });
  assert.equal(slowHost.done.length, 1, 'a minute later, still not pressed twice');
  // Two Plays in one list are two controls: the second isn't taken for the first.
  const LIST = { ...SPOTIFY, elements: [{ id: 1, role: 'button', label: 'Play', in: 'Songs', depth: 3, frame: frame(100, 100) }, { id: 2, role: 'button', label: 'Play', in: 'Songs', depth: 3, frame: frame(100, 160) }] };
  const rows = scripted({ action: { action: 'click', id: 1 } }, { action: { action: 'click', id: 2 } }, { action: { action: 'finish', say: 'Playing.', success: true } });
  const rowsHost = fakeHost(LIST);
  await runDesktopAgent({ goal: 'play the second song', host: rowsHost.host, model: rows.model, confirm: async () => true, platform: 'darwin', wait: async () => undefined });
  assert.equal(rowsHost.done.length, 2);
  // Something done in between, and it's a new press.
  const between = await run(press, { action: { action: 'press', keys: 'down' } }, press, { action: { action: 'finish', say: 'Paused.', success: true } });
  assert.equal(between.done.length, 3);
});

test('the caption is what the user said at once, then the model\'s own, given once', async () => {
  const steps = [];
  await runDesktopAgent({
    goal: 'go to iMessage and text Trisha Seth hello',
    host: fakeHost(MESSAGES).host,
    model: scripted(
      { task: 'Texting Trisha hello.', action: { action: 'wait', ms: 100 } },
      { task: 'Something else', action: { action: 'finish', say: 'Sent.', success: true } }
    ).model,
    confirm: async () => true,
    onStep: (step) => steps.push(step),
    platform: 'darwin'
  });
  assert.deepEqual(
    steps.filter((step) => step.phase === 'task'),
    [
      { phase: 'task', caption: 'Go to iMessage and text Trisha…', by: 'goal' },
      { phase: 'task', caption: 'Texting Trisha hello', by: 'model' }
    ]
  );
  assert.equal(steps[0].phase, 'task', 'the caption comes before anything else');
});

test('a sensitive step waits for the user; "no" means nothing is done', async () => {
  const asked = [];
  const { host, done } = fakeHost(MESSAGES);
  const declined = await runDesktopAgent({
    goal: 'text Sam that I am late',
    host,
    model: scripted({ actions: [{ action: 'type', id: 0, text: 'I am late' }, { action: 'click', id: 1 }] }).model,
    confirm: async (ask) => (asked.push(ask), false),
    platform: 'darwin'
  });
  // What it did before the no is said with it (2026-12-15, done-so-far.js): the words typed never are.
  assert.deepEqual(declined, { ok: false, say: 'Okay, I didn’t do that.', actions: 1, did: ['Typed into “Message” in Messages'], declined: true });
  assert.deepEqual(done, [{ action: 'type', id: 0, text: 'I am late' }], 'typed, but never sent');
  // Asked as a person would ask it, and where: the pill's "Click “Send”" stays the pill's.
  assert.deepEqual(asked, [{ label: 'Press “Send” in Messages', reason: 'it may send, buy or delete something' }]);

  const approved = fakeHost(MESSAGES);
  const sent = await runDesktopAgent({
    goal: 'text Sam that I am late',
    host: approved.host,
    model: scripted({ action: { action: 'click', id: 1 } }, { action: { action: 'finish', say: 'Sent.', success: true } }).model,
    confirm: async () => true,
    platform: 'darwin'
  });
  assert.equal(sent.ok, true);
  assert.deepEqual(approved.done, [{ action: 'click', id: 1 }]);
});

test('a password field is refused, told to the model, and never touched', async () => {
  const { model, prompts } = scripted({ action: { action: 'click', id: 2 } }, { action: { action: 'finish', say: 'I can’t enter passwords.', success: false } });
  const { host, done } = fakeHost(MESSAGES);
  const result = await runDesktopAgent({ goal: 'sign in', host, model, confirm: async () => true, platform: 'darwin' });
  assert.equal(result.ok, false);
  assert.deepEqual(done, []);
  assert.equal(prompts[1].lastResult.detail, 'Jester never types into password fields.');
});

test('bad replies get one second chance; failed requests and cancellation end the task', async () => {
  const twice = await runDesktopAgent({ goal: 'play Gunna', host: fakeHost(SPOTIFY).host, model: scripted({ action: { action: 'dance' } }, { nonsense: true }).model, confirm: async () => true });
  assert.equal(twice.say, 'The AI model’s replies didn’t make sense, so I stopped.');

  const notJson = Object.assign(new Error('The model did not return valid JSON.'), { code: 'invalid_json' });
  const recovered = await runDesktopAgent({ goal: 'play Gunna', host: fakeHost(SPOTIFY).host, model: scripted(notJson, { action: { action: 'finish', say: 'Done.', success: true } }).model, confirm: async () => true });
  assert.equal(recovered.ok, true);

  const limited = Object.assign(new Error('Every model is rate-limited until 12:00.'), { code: 'rate_limit' });
  const busy = await runDesktopAgent({ goal: 'play Gunna', host: fakeHost(SPOTIFY).host, model: scripted(limited).model, confirm: async () => true });
  assert.equal(busy.say, 'The AI models are at their limits for now. Try again in a minute.');

  const controller = new AbortController();
  controller.abort();
  const cancelled = await runDesktopAgent({ goal: 'play Gunna', host: fakeHost(SPOTIFY).host, model: scripted().model, confirm: async () => true, signal: controller.signal });
  assert.equal(cancelled.cancelled, true);
});

/** A driver with an app in front, and whose field has the keyboard focus. */
function fakeDriver({ front = 42, focusedIn = 42, secure = false, comesBack = true } = {}) {
  const calls = [];
  const state = { front, focusedIn, secure };
  return {
    calls,
    state,
    activate: async (app) => {
      calls.push(['activate', app.pid]);
      if (comesBack) state.front = app.pid;
    },
    driver: {
      call: async (cmd, params) => {
        calls.push([cmd, params]);
        if (cmd === 'act' && params.element === 2) throw new Error('AXPress didn’t work on it');
        if (cmd === 'frontmost') return { app: { pid: state.front } };
        if (cmd === 'focused') return { element: { secure: state.secure }, app: { pid: state.focusedIn } };
        return {};
      }
    }
  };
}
// With working behind off (Settings), as on Windows: an app that isn't in front is brought there before keys or a click.
// What's done to one where it is has its own tests (desktop-atticus2.test.mjs).
const hostWith = (fake) =>
  createDesktopHost({ driver: fake.driver, activate: fake.activate, openApp: async () => ({ ok: true, text: 'Opening Notes' }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, behind: () => false });

test('macOS’s own dialog in front ends the task with why, rather than a minute of “isn’t in front any more”', async () => {
  // 2026-11-14: a picture of the window brought up macOS's screen-recording consent, and every step after failed.
  const { MACOS_ASKING } = await import('../desktop/src/main/agent/host.js');
  const dialog = { calls: [], driver: { call: async (cmd) => (cmd === 'frontmost' ? { app: { name: 'UserNotificationCenter', pid: 900 } } : cmd === 'focused' ? { element: {}, app: { pid: 900 } } : {}) }, activate: async () => undefined };
  const host = createDesktopHost({ driver: dialog.driver, activate: dialog.activate, openApp: async () => ({ ok: false, text: 'Calculator didn’t come to the front.' }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, platform: 'darwin' });
  assert.deepEqual(await host.execute({ action: 'type', text: 'hello' }, SPOTIFY), { ok: false, asking: true, detail: MACOS_ASKING });
  assert.deepEqual(await host.execute({ action: 'open_app', name: 'Calculator' }, SPOTIFY), { ok: false, asking: true, detail: MACOS_ASKING });
  assert.match(MACOS_ASKING, /macOS is asking you something in a dialog of its own.*answer it, then say “keep going”/);
  // The task's app is the active one, and the dialog is over everything all the same (the driver's `top`): still the user's to answer.
  const over = { driver: { call: async (cmd) => (cmd === 'frontmost' ? { app: { name: 'Spotify', pid: 42 }, top: { name: 'UserNotificationCenter', pid: 900 } } : {}) }, activate: async () => undefined };
  const covered = createDesktopHost({ driver: over.driver, activate: over.activate, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, platform: 'darwin' });
  assert.deepEqual(await covered.execute({ action: 'type', text: 'hello' }, SPOTIFY), { ok: false, asking: true, detail: MACOS_ASKING });
  // Another app in front is still only that: the step failed, and the model's told.
  const other = fakeDriver({ front: 77, comesBack: false });
  const plain = await createDesktopHost({ driver: other.driver, activate: other.activate, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, platform: 'darwin' }).execute({ action: 'type', text: 'hello' }, SPOTIFY);
  assert.equal(plain.asking, undefined);
  assert.match(plain.detail, /isn’t in front any more/);
  // The whole run stops there, saying so, at the first step that meets it: no second try, no new plan.
  let asked = 0;
  const ended = await runDesktopAgent({ goal: 'type hello', host, model: async () => ((asked += 1), { json: { action: { action: 'type', text: 'hello' } } }), confirm: async () => true, platform: 'darwin' });
  assert.equal(ended.ok, false);
  assert.equal(ended.say, MACOS_ASKING);
  assert.equal(ended.asking, true);
  assert.equal(asked, 1);
});

test('a place step names the window meant by its title, for an app with several', async () => {
  // 2026-12-07: "move my VS Code window running Jester's code to the laptop": VS Code had a window per folder.
  const asked = [];
  const host = createDesktopHost({ driver: fakeDriver().driver, activate: async () => undefined, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), place: async (request) => (asked.push(request), { ok: true, text: 'Moved.' }), wait: async () => undefined, platform: 'darwin' });
  assert.deepEqual(await host.execute({ action: 'place', where: 'full', screen: 'laptop', app: 'Visual Studio Code', window: 'jester-extension' }, SPOTIFY), { ok: true, detail: 'Moved.' });
  // No app named: the one read, and still the window named.
  await host.execute({ action: 'place', where: 'left', window: 'Premium' }, SPOTIFY);
  // Neither: as before, the app read and its window in front.
  await host.execute({ action: 'place', where: 'right' }, SPOTIFY);
  assert.deepEqual(asked, [
    { app: 'Visual Studio Code', window: 'jester-extension', where: 'full', screen: 'laptop' },
    { app: null, pid: 42, name: 'Spotify', window: 'Premium', where: 'left', screen: 'current' },
    { app: null, pid: 42, name: 'Spotify', where: 'right', screen: 'current' }
  ]);
});

test('the host presses through accessibility, clicks where drawn if refused, and guards typing', async () => {
  const fake = fakeDriver();
  const { calls } = fake;
  const host = hostWith(fake);
  assert.deepEqual(await host.execute({ action: 'click', id: 2 }, SPOTIFY), { ok: true, detail: 'clicked where it is drawn' });
  // An older driver with no `point`: the middle of the frame the screen was read with.
  assert.deepEqual(calls.slice(0, 4), [
    ['act', { snapshot: 7, element: 2, action: 'press' }],
    ['frontmost', undefined],
    ['act', { snapshot: 7, element: 2, action: 'point' }],
    ['click', { x: 440, y: 215 }]
  ]);

  calls.length = 0;
  // A search field's text is replaced: the app and its focus checked before anything's written
  // (Enter follows), set outright where it takes that (this one didn't say), else selected and
  // typed over — and read back before Enter.
  assert.deepEqual(await host.execute({ action: 'type', id: 0, text: 'gunna', enter: true }, SPOTIFY), { ok: true });
  // First, where the pointer is: the click before put it there, and if the user had moved it since, the task is
  // theirs (host.js handsOff).
  assert.deepEqual(calls.map(([cmd, params]) => (cmd === 'act' ? `act ${params.action}` : cmd)), ['cursor', 'frontmost', 'act focus', 'focused', 'act setValue', 'key', 'text', 'act read', 'key']);
  assert.deepEqual(calls[5], ['key', { key: 'a', modifiers: ['cmd'] }]);
  const focusedSecure = (fake.state.secure = true);
  assert.ok(focusedSecure);

  assert.deepEqual(await host.execute({ action: 'type', text: 'hunter2' }, SPOTIFY), { ok: false, detail: 'Jester never types into password fields.' });
  assert.equal(calls.filter(([cmd]) => cmd === 'text').length, 1, 'nothing more was typed');
  // What find lists is numbered as this read is, so this read is the next step's screen too.
  assert.deepEqual(await host.execute({ action: 'find', query: 'shuffle' }, SPOTIFY), { ok: true, detail: '1 found', found: ['[3] checkbox "Shuffle" (unchecked)'], snapshot: SPOTIFY });
});

test('keys go only to the app that was read: brought back to the front, or nothing is typed', async () => {
  // VS Code came to the front while the step waited for an OK: Messages is brought back first.
  const back = fakeDriver({ front: 7, focusedIn: 9 });
  const typed = await hostWith(back).execute({ action: 'type', id: 0, text: 'hello', enter: true }, MESSAGES);
  assert.deepEqual(typed, { ok: true });
  assert.deepEqual(back.calls.filter(([cmd]) => ['activate', 'text', 'key'].includes(cmd)), [
    ['activate', 9],
    ['key', { key: 'a', modifiers: ['cmd'] }],
    ['text', { text: 'hello' }],
    ['key', { key: 'enter', modifiers: [] }]
  ]);

  // It won't come back: nothing is typed, and the model is told why.
  const stuck = fakeDriver({ front: 7, comesBack: false });
  assert.deepEqual(await hostWith(stuck).execute({ action: 'type', id: 0, text: 'hello', enter: true }, MESSAGES), {
    ok: false,
    detail: 'Messages isn’t in front any more, so nothing was typed or clicked.'
  });
  assert.equal(stuck.calls.some(([cmd]) => cmd === 'text' || cmd === 'key'), false);

  // In front, but the keyboard focus is in another app's field: still nothing.
  const elsewhere = fakeDriver({ front: 9, focusedIn: 7 });
  assert.equal((await hostWith(elsewhere).execute({ action: 'type', text: 'hello' }, MESSAGES)).ok, false);
  assert.equal(elsewhere.calls.some(([cmd]) => cmd === 'text'), false);

  // Keys and scrolling wait for it too; a press through accessibility reaches the element anywhere.
  const keys = fakeDriver({ front: 7, comesBack: false });
  assert.equal((await hostWith(keys).execute({ action: 'press', keys: 'cmd+n' }, MESSAGES)).ok, false);
  assert.equal((await hostWith(keys).execute({ action: 'scroll', direction: 'down' }, MESSAGES)).ok, false);
  assert.equal(keys.calls.some(([cmd]) => cmd === 'key' || cmd === 'scroll'), false);
  assert.deepEqual(await hostWith(fakeDriver({ front: 7, comesBack: false })).execute({ action: 'click', id: 1 }, MESSAGES), { ok: true, detail: '' });
});

test('a send that was approved and done is never repeated in the same task', async () => {
  const asked = [];
  const { host, done } = fakeHost(MESSAGES);
  const result = await runDesktopAgent({
    goal: 'text Trisha hello',
    host,
    model: scripted(
      { action: { action: 'type', id: 0, text: 'hello', enter: true } },
      // The sent message doesn't show: the model asks to send it again, naming the field differently.
      { action: { action: 'type', id: 0, text: 'hello', enter: true } },
      { action: { action: 'type', id: 0, text: 'hello', enter: true } }
    ).model,
    confirm: async (ask) => (asked.push(ask.label), true),
    platform: 'darwin'
  });
  assert.equal(asked.length, 1, 'asked once');
  assert.equal(done.length, 1, 'sent once');
  assert.deepEqual(result, { ok: false, say: 'I’d already done “Type “hello” in “Message”, then Enter” once, so I stopped rather than do it again.', actions: 1, did: ['Typed into “Message” in Messages, then pressed Return, with the user’s OK'] });
});

test('a screen that won\'t read is tried again, twice, then the user gets a plain message', async () => {
  let reads = 0;
  const flaky = (failures) =>
    createDesktopHost({
      driver: { call: async (cmd) => (cmd === 'snapshot' && reads++ < failures ? Promise.reject(new Error('the app has no window on screen to read')) : MESSAGES) },
      activate: async () => undefined,
      openApp: async () => ({ ok: true, text: '' }),
      openUrl: async () => undefined,
      dispatch: async () => ({ ok: true }),
      wait: async () => undefined
    });
  assert.equal((await flaky(1).observe()).ok, true, 'a second read can succeed');

  reads = 0;
  const steps = [];
  const result = await runDesktopAgent({ goal: 'text Trisha hello', host: flaky(6), model: scripted().model, confirm: async () => true, onStep: (step) => steps.push(step) });
  assert.equal(reads, 6, 'three goes of two reads, a moment apart, then gave up');
  assert.equal(result.say, 'I couldn’t read what’s on screen (the app in front has no window I can read), so I stopped.');
  assert.deepEqual(steps.at(-1), { phase: 'unseen', detail: 'the app has no window on screen to read' });

  // After a step that did something, the user hears what was done.
  const { host } = fakeHost(MESSAGES);
  let looks = 0;
  // Read to choose the step, and again after the yes (the same screen): then it can't be read.
  host.observe = async () => (looks++ < 2 ? { ok: true, snapshot: MESSAGES } : { ok: false, detail: 'gone' });
  const sent = await runDesktopAgent({ goal: 'text Trisha hello', host, model: scripted({ action: { action: 'type', id: 0, text: 'hello', enter: true } }).model, confirm: async () => true, platform: 'darwin' });
  assert.equal(sent.say, 'I did “Type “hello” in “Message”, then Enter”, but then couldn’t read the screen to check it, so I stopped.');

  // Why, when it's something the user can put right; never the driver's words, which name windows.
  assert.equal(unseen('Accessibility permission has not been granted'), 'I couldn’t read what’s on screen (Jester isn’t allowed Accessibility in System Settings), so I stopped.');
  assert.equal(unseen('no ordinary window is on screen', 'Open Google Chrome'), 'I did “Open Google Chrome”, but then couldn’t read the screen to check it (no window is open on this screen), so I stopped.');
  const titled = unseen('the app has no window to read (on screen: []; its windows: [(Some("AXWindow"), None, Some("Bank statement"), None)])');
  assert.equal(titled, 'I couldn’t read what’s on screen (the app in front has no window I can read), so I stopped.');
  assert.equal(unseen('jester-driver: "snapshot" timed out'), 'I couldn’t read what’s on screen (the app in front took too long to answer), so I stopped.');
});
