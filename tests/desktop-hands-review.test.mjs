/**
 * What a read-through of his hands (the code that clicks, types and asks leave on the Mac) found on 2026-12-11.
 *
 * The fakes here keep the rules the real driver keeps, where an older test's didn't: it acts on its newest read
 * alone (mac.rs act), which is how a texted code that could never be typed went unnoticed; and what it says is in
 * front is the active app's window, or, when that app has none, the window on top standing in for it.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { approvalAnswer } from '../jester-extension/src/background/browser-intent.js';
import { bareAnswer } from '../desktop/src/main/conversation.js';
import { classify } from '../desktop/src/main/agent/actions.js';
import { runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { createDesktopHost, NOT_ANSWERING, sameField } from '../desktop/src/main/agent/host.js';
import { unseen } from '../desktop/src/main/agent/loop.js';
import { replaySteps } from '../desktop/src/main/agent/replay.js';
import { screenChanges } from '../desktop/src/main/agent/screen.js';
import { describePlan, parseShortcut } from '../desktop/src/main/os-actions.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';

// The assistant reaches Electron through chrome-bridge.js; its pages are all these tests need.
const electron = `data:text/javascript,
  export const app = {}, BrowserWindow = {}, ipcMain = {};
  export const webContents = { getAllWebContents: () => [] };`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createAssistant } = await import('../desktop/src/main/assistant.js');

const source = (file) => fs.readFileSync(new URL(`../desktop/${file}`, import.meta.url), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const base = { openApp: async () => ({ ok: true, text: 'Opening' }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, platform: 'darwin' };
const frame = (x, y, w, h) => ({ x, y, w, h });

// ---------------------------------------------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------------------------------------------

test('leave is all of what’s said, and a no is any of it', () => {
  // Each of these opens with a yes-word. Until 2026-12-11 that was all that was read, and the send, the purchase
  // or the delete being asked about went ahead.
  for (const said of ['Okay, no.', 'Yeah, no.', 'OK stop', 'Okay wait no', 'Sure... no don’t', 'ok cancel that', 'okay later', 'yes but later', 'yeah hold on']) {
    assert.equal(approvalAnswer(said), 'no', said);
  }
  for (const said of ['no', 'Nope.', 'don’t', "don't", 'do not', 'wait', 'not yet', 'not now', 'never mind', 'nevermind', 'stop', 'cancel']) assert.equal(approvalAnswer(said), 'no', said);
  for (const said of ['yes', 'Yes.', 'yeah', 'Okay.', 'OK, go ahead', 'yes please', 'sure thing', 'Sure, why not', 'do it', 'go for it', 'okay do it now', 'yep send it', 'allow it', 'confirm']) {
    assert.equal(approvalAnswer(said), 'yes', said);
  }
  // A yes with a condition, a correction or a question in it isn't leave: it's asked again, or is a new request.
  // A yes is a yes and nothing else besides: what opens with one and goes on to something else isn't leave (the
  // extension's reviewer, 2026-12-11: each of these approved a step after the first fix, which only looked for a no).
  for (const said of ['okay so what', 'yes but first', 'ok which one', 'yeah what is it', 'okay if you must', 'sure or maybe', 'open my calendar', '',
    'okay let me think', 'ok go back', 'ok reject it', 'okay too expensive', 'okay changed my mind', 'ok bad idea', 'okay that is wrong', 'yes yes yes yes yes yes yes']) {
    assert.equal(approvalAnswer(said), null, said);
  }
});

test('heard by the always-on mic, a no that opens with “okay” or “yeah” is a no too', () => {
  const asked = 'Send “hello” to Trisha?';
  // Until 2026-12-11 these were neither: the question waited on, or the words went to his model as something new.
  for (const said of ['Okay, no.', 'Yeah, no.', 'Okay. No.', 'oh wait, don’t', 'Wait.', 'ok stop', 'well, not now', 'sorry, no']) assert.equal(bareAnswer(said, asked), 'no', said);
  for (const said of ['okay', 'Okay, go ahead', 'yeah', 'Yes, send it.']) assert.equal(bareAnswer(said, asked), 'yes', said);
  for (const said of ['No. Send it.', 'wait a second', 'okay so what', 'well okay', 'oh yeah']) assert.equal(bareAnswer(said, asked), '', said);
});

function quietAssistant() {
  const shown = [];
  const assistant = createAssistant({
    ...base,
    driver: { call: () => Promise.resolve({}) },
    activate: async () => undefined,
    listen: () => undefined,
    prompt: { show: (text, how) => shown.push([text, how?.again === true]), hide: () => shown.push(['hidden']) },
    // Answered at once here: how soon a yes may come is answer-timing's test.
    armMs: 0
  });
  return { assistant, shown };
}
const asking = async (assistant) => {
  while (!assistant.asking) await tick();
};

test('said to a waiting send, “Okay, no.” refuses it; “okay so what” answers nothing, and it’s asked again', async () => {
  const { assistant, shown } = quietAssistant();
  const refused = assistant.confirm('Send “hello” in Messages');
  await asking(assistant);
  assert.equal(assistant.heard('Okay, no.'), true);
  assert.equal(await refused, false);

  const again = assistant.confirm('Send “hello” in Messages');
  await asking(assistant);
  assistant.heard('okay so what');
  assert.equal(assistant.asking, true, 'still waiting on a yes or a no');
  assert.deepEqual(shown.at(-1), ['Send “hello” in Messages?', true]);
  assistant.heard('Yes, go ahead.');
  assert.equal(await again, true);
});

test('a task that’s been stopped asks nothing, and a second question ends the first', async () => {
  const { assistant } = quietAssistant();
  let chrome = null;
  const task = assistant.elsewhere('book the table in Chrome', (signal) => new Promise((resolve) => (chrome = { signal, resolve })));
  while (!chrome) await tick();
  // Two questions from the task, the first never answered: until 2026-12-11 the first never came back at all.
  const one = assistant.question('Use the work account');
  const two = assistant.question('Send it');
  assert.equal(await one, null, 'nobody answered it');
  assert.equal(assistant.asked.label, 'Send it');
  assistant.answer(true);
  assert.equal(await two, true);
  // Stopped, and then its next question arrives. A listener for "abort" on a signal already aborted never runs:
  // the question went up after the Stop, and took the next thing said for its answer.
  const stopping = assistant.cancel();
  assert.equal(chrome.signal.aborted, true);
  assert.equal(await assistant.question('Delete the draft'), null, 'no yes, and no “no” of theirs');
  assert.equal(assistant.asking, false, 'nothing is asked after Stop');
  assert.equal(await assistant.question('Which account?', { options: ['Work', 'Home'] }), null);
  chrome.resolve(null);
  await stopping;
  await task;
});

test('a shop’s last button and an app’s “Remove” are asked about, by the names they really have', () => {
  const pressed = (label) => classify({ action: 'click', id: 0 }, { screen: { app: { name: 'Google Chrome', pid: 1 }, window: { title: 'Ramen kit' }, elements: [{ id: 0, role: 'button', label }] }, goal: 'order the ramen kit' }).category;
  const asked = [
    'Place your order', 'Place order', 'Place Your Order', 'Complete purchase', 'Complete your order', 'Confirm booking', 'Confirm and pay', 'Pay $12.00',
    'Book now', 'Book', 'Reserve', 'Reserve a table', 'Order again', 'Place bid', 'Buy now',
    'Remove', 'Remove from cart', 'Discard draft', 'Clear all', 'Clear browsing data', 'Unsubscribe', 'Cancel subscription', 'Don’t Save', 'Delete', 'Deactivate'
  ];
  for (const label of asked) assert.equal(pressed(label), 'sensitive', label);
  // What only goes somewhere, or is another thing altogether, still isn't asked about.
  for (const label of ['Order history', 'Bookmarks', 'Books', 'Add to cart', 'Clear', 'All Clear', 'Cancel', 'Continue shopping', 'Search', 'Reservations', 'Next']) assert.equal(pressed(label), 'browse', label);
});

// ---------------------------------------------------------------------------------------------------------------
// A code that came by text
// ---------------------------------------------------------------------------------------------------------------

/** A driver that acts on its newest read alone, as mac.rs does ("the screen has been read again since"). */
function strictDriver(screenAt) {
  let number = 0;
  const acts = [];
  const values = new Map();
  const driver = {
    call: async (cmd, params = {}) => {
      if (cmd === 'frontmost') return { app: { pid: 42, name: 'Discord' } };
      if (cmd === 'focused') return { element: { role: 'AXTextField', secure: false }, app: { pid: 42 } };
      if (cmd === 'snapshot') {
        number += 1;
        return { ...screenAt(number), snapshot: number };
      }
      if (cmd === 'act') {
        acts.push(`${params.action}:${params.element}@${params.snapshot}`);
        if (params.snapshot !== number) throw new Error('the screen has been read again since; use the newest numbers');
        if (params.action === 'setValue') {
          values.set(params.element, params.value);
          return { landed: true, value: params.value };
        }
      }
      return {};
    }
  };
  return { driver, acts, values };
}
const codes = { ready: true, hiding: false, scrub: (text) => text, claim: async () => ({ ok: true, code: '482913', service: 'Discord' }) };
const codeHost = (fake) => createDesktopHost({ ...base, driver: fake.driver, activate: async () => undefined, behind: () => false, codes });
const enterCode = (host, seen, id) => host.execute({ action: 'enter_code', id }, seen.snapshot, { goal: 'log me into Discord', ask: { confirm: async () => true, pick: async () => null } });

test('enter_code types the code on the read it has just made: the driver takes no other', async () => {
  const login = () => ({
    app: { name: 'Discord', pid: 42 },
    window: { title: 'Log in to Discord', id: 5 },
    elements: [
      { id: 1, role: 'text', label: 'Enter the code we texted you' },
      { id: 2, role: 'textfield', label: 'Code', value: '', frame: frame(100, 200, 200, 30) },
      { id: 3, role: 'button', label: 'Verify' }
    ]
  });
  const fake = strictDriver(login);
  const host = codeHost(fake);
  const done = await enterCode(host, await host.observe(), 2);
  // Until 2026-12-11: "The code couldn’t be typed into that field", every time, and the code was used up.
  assert.equal(done.ok, true, done.detail);
  assert.deepEqual(fake.acts, ['setValue:2@2'], 'typed with the second read’s numbers, the first being stale');
  assert.equal(fake.values.get(2), '482913');
  assert.equal(JSON.stringify(done).includes('482913'), false);
});

test('enter_code finds its boxes again when the page has moved them, and types nothing when the field has gone', async () => {
  // Six boxes with no names. By the time the code has come, a line has appeared above them: they're lower, and
  // every number on the screen is one more.
  const boxes = (y, from) => Array.from({ length: 6 }, (_, i) => ({ id: from + i, role: 'textfield', label: '', value: '', frame: frame(100 + i * 50, y, 40, 48) }));
  const page = (read) => ({
    app: { name: 'Discord', pid: 42 },
    window: { title: 'Log in to Discord', id: 5 },
    elements: read === 1
      ? [{ id: 0, role: 'text', label: 'Enter the code' }, ...boxes(200, 1), { id: 7, role: 'button', label: 'Verify' }]
      : [{ id: 0, role: 'text', label: 'Enter the code' }, { id: 1, role: 'text', label: 'We texted it to the number ending 42' }, ...boxes(230, 2), { id: 8, role: 'button', label: 'Verify' }]
  });
  const fake = strictDriver(page);
  const host = codeHost(fake);
  const done = await enterCode(host, await host.observe(), 1);
  assert.equal(done.ok, true, done.detail);
  assert.match(done.detail, /a figure in each of the 6 boxes/);
  assert.deepEqual([...fake.values.entries()], [[2, '4'], [3, '8'], [4, '2'], [5, '9'], [6, '1'], [7, '3']]);
  assert.ok(fake.acts.every((act) => act.endsWith('@2')));

  // The page moved on while the code was coming: no field of the kind is left to take it.
  const gone = strictDriver((read) => (read === 1 ? page(1) : { app: { name: 'Discord', pid: 42 }, window: { title: 'Discord', id: 5 }, elements: [{ id: 0, role: 'text', label: 'Welcome back' }] }));
  const left = await enterCode(codeHost(gone), await codeHost(gone).observe(), 1);
  assert.equal(left.ok, false);
  assert.match(left.detail, /moved or went/);
  assert.deepEqual(gone.acts, [], 'nothing is typed into a guess');

  // Which field it is: where it was; else by its name; never one that could be either of two.
  const before = { elements: [{ id: 4, role: 'textfield', label: 'Code', frame: frame(10, 10, 100, 30) }] };
  const moved = { elements: [{ id: 9, role: 'textfield', label: 'Email', frame: frame(10, 10, 100, 30) }, { id: 10, role: 'textfield', label: 'Code', frame: frame(10, 80, 100, 30) }] };
  assert.equal(sameField(before, before.elements[0], moved).id, 10, 'by name, though another field is now where it was');
  const twins = { elements: [{ id: 1, role: 'textfield', label: 'Code', frame: frame(10, 80, 100, 30) }, { id: 2, role: 'textfield', label: 'Code', frame: frame(10, 160, 100, 30) }] };
  assert.equal(sameField(before, before.elements[0], twins), null);
});

// ---------------------------------------------------------------------------------------------------------------
// An app worked on behind another
// ---------------------------------------------------------------------------------------------------------------

const BUSY = 'the app has no window to read (on screen: [(0.0, 0.0, 800.0, 600.0)]; its windows: [])';
const QUIT = 'the app has no window to read (on screen: []; its windows: [])';

/** Notes behind Slack. `fail`: how many reads of Notes fail next, and with what. `activate` brings an app forward. */
function notesBehindSlack({ picture = null } = {}) {
  const state = { front: 77, fail: 0, why: BUSY, number: 0 };
  const calls = [];
  const notes = () => ({ snapshot: ++state.number, app: { name: 'Notes', pid: 42 }, window: { title: 'Notes', id: 9, frame: frame(0, 0, 800, 600) }, elements: [{ id: 0, role: 'button', label: 'New Note', frame: frame(10, 10, 40, 20) }] });
  const slack = () => ({ snapshot: ++state.number, app: { name: 'Slack', pid: 77 }, window: { title: 'general', id: 3, frame: frame(0, 0, 800, 600) }, elements: [{ id: 0, role: 'textarea', label: 'Message to general', value: '', focused: true, frame: frame(10, 500, 700, 60) }] });
  const driver = {
    call: async (cmd, params = {}) => {
      calls.push(cmd === 'snapshot' ? `snapshot:${params.pid ?? 'front'}` : cmd === 'act' ? `act:${params.action}` : cmd === 'key' ? `key:${params.key}` : cmd);
      if (cmd === 'frontmost') return { app: { pid: state.front, name: state.front === 77 ? 'Slack' : 'Notes' } };
      if (cmd === 'focused') return { element: { role: 'AXTextArea', secure: false }, app: { pid: state.front } };
      if (cmd === 'glance') return { allowed: false };
      if (cmd !== 'snapshot') return {};
      if (params.pid === 42 && state.fail > 0) {
        state.fail -= 1;
        throw new Error(state.why);
      }
      return params.pid === 42 || state.front === 42 ? notes() : slack();
    }
  };
  const host = createDesktopHost({
    ...base,
    driver,
    picture,
    activate: async (app) => {
      calls.push(`activate:${app.pid}`);
      state.front = app.pid;
    }
  });
  /** A press on Notes where it is, which is what makes it the app the task stays on. */
  const begun = async () => {
    host.begin();
    const pressed = await host.execute({ action: 'click', id: 0 }, notes(), { verify: true });
    assert.equal(pressed.snapshot.app.name, 'Notes');
  };
  return { state, calls, host, begun, notes };
}

test('one read of the app a task is on that fails doesn’t hand the task the app in front', async () => {
  const { state, calls, host, begun } = notesBehindSlack();
  await begun();
  // Busy for a moment: read again, and it's there. Until 2026-12-11 this gave Slack's window, as the screen, and
  // the step chosen next was done to Slack.
  state.fail = 1;
  assert.equal((await host.observe()).snapshot.app.name, 'Notes');
  // Not answering at all, its window still on screen: said, and the task isn't moved to another app.
  state.fail = 2;
  const unread = await host.observe();
  assert.deepEqual(unread, { ok: false, detail: NOT_ANSWERING });
  assert.match(unseen(unread.detail), /the app I was working in isn’t answering/);
  assert.equal((await host.observe()).snapshot.app.name, 'Notes', 'and it’s still the one read once it answers');
  assert.equal(calls.filter((call) => call === 'snapshot:front').length, 0, 'the window in front was never read as the task’s');
  // Gone (quit, or its window closed): then what's in front is read, as before.
  state.fail = 2;
  state.why = QUIT;
  assert.equal((await host.observe()).snapshot.app.name, 'Slack');
});

test('a picture is taken of the app in front: one being worked on behind another is brought forward for it', async () => {
  const pictured = [];
  const picture = Object.assign(async (snapshot) => (pictured.push([snapshot.app.name, fake.state.front]), { ok: true, image: { mimeType: 'image/jpeg', data: 'x' }, marked: [0] }), { allowed: () => true });
  const fake = notesBehindSlack({ picture });
  await fake.begun();
  fake.calls.length = 0;
  const shot = await fake.host.execute({ action: 'screenshot' }, fake.notes(), {});
  assert.equal(shot.ok, true, shot.detail);
  // Until 2026-12-11 the picture was the display cut to Notes' frame with Slack over it: Slack's pixels under
  // Notes' numbers.
  assert.deepEqual(pictured, [['Notes', 42]], 'Notes was in front when its picture was taken');
  assert.ok(fake.calls.indexOf('activate:42') >= 0);
  assert.equal(shot.snapshot.app.name, 'Notes');
});

test('a way learned for the app in front isn’t replayed on the app the last task stayed on', async () => {
  const { host, begun } = notesBehindSlack();
  await begun();
  const steps = [{ action: { action: 'press', keys: 'space' }, app: 'Slack' }];
  // Until 2026-12-11: {ok:false, detail:"Slack wasn’t in front"}, with Slack in front, and the model handed that.
  assert.deepEqual(await replaySteps({ steps, goal: 'pause it', host, platform: 'darwin' }), { ok: true });
  assert.match(source('src/main/agent/replay.js'), /host\.begin\?\.\(\);/);
});

// ---------------------------------------------------------------------------------------------------------------
// Which app is in front
// ---------------------------------------------------------------------------------------------------------------

const CHROME = { snapshot: 1, app: { name: 'Google Chrome', pid: 42, bundleId: 'com.google.Chrome' }, window: { title: 'Google', id: 7, frame: frame(0, 0, 1200, 800) }, elements: [{ id: 0, role: 'combobox', label: 'Search', value: '', frame: frame(300, 300, 500, 40) }] };

/**
 * Chrome's window on top, and another app active that has no window of its own on screen (the desktop clicked,
 * its last window closed): the driver gives Chrome's window, and says who's active. `focus`: what the keyboard
 * focus reads as until Chrome is active.
 */
function chromeNotActive(focus, { behind = false } = {}) {
  const state = { active: 500, field: '' };
  const sent = [];
  const driver = {
    call: async (cmd, params = {}) => {
      if (cmd === 'frontmost') return state.active === 42 ? { app: CHROME.app } : { app: CHROME.app, active: { pid: 500, name: 'Finder' } };
      if (cmd === 'focused') return state.active === 42 ? { element: { role: 'AXComboBox', secure: false }, app: { pid: 42 } } : focus();
      if (cmd === 'snapshot') return CHROME;
      if (cmd === 'act' && params.action === 'setValue') throw new Error('web pages don’t take text set this way; type it instead');
      if (cmd === 'act' && params.action === 'read') return { value: state.field, tail: '', length: state.field.length, contains: state.field.includes(params.value ?? '') };
      if (cmd === 'text' || cmd === 'textBehind') {
        sent.push([cmd, state.active]);
        if (cmd === 'textBehind' || state.active === 42) state.field = params.text;
      }
      if (cmd === 'key' || cmd === 'keyBehind') sent.push([`${cmd}:${params.key}`, state.active]);
      return {};
    }
  };
  const host = createDesktopHost({
    ...base,
    driver,
    behind: () => behind,
    activate: async (app) => {
      sent.push(['activate', app.pid]);
      state.active = app.pid;
    }
  });
  return { host, sent, state };
}
const desktopHasFocus = async () => ({ element: { role: 'AXScrollArea', secure: false }, app: { pid: 500, name: 'Finder' }, secureInput: false });
const nothingHasFocus = async () => {
  throw new Error('nothing has the keyboard focus');
};
const typed = { action: 'type', id: 0, text: 'ramen near me', enter: true };

test('the window on top isn’t the app in front when another app is active: it’s brought forward before any key', async () => {
  // The keyboard is another app's. Until 2026-12-11 Chrome looked to be in front, so it was never brought forward,
  // and every try ended "Google Chrome isn’t in front any more, so nothing was typed or clicked."
  const refused = chromeNotActive(desktopHasFocus);
  assert.deepEqual(await refused.host.execute(typed, CHROME, {}), { ok: true, landed: true });
  assert.deepEqual(refused.sent, [['activate', 42], ['key:a', 42], ['text', 42], ['key:enter', 42]]);

  // Nothing has the keyboard at all. Until 2026-12-11 the text and the Enter were posted to whatever was active,
  // and the step was called done.
  const lost = chromeNotActive(nothingHasFocus);
  assert.equal((await lost.host.execute({ action: 'type', text: 'ramen near me', enter: true }, CHROME, {})).ok, true);
  assert.deepEqual(lost.sent[0], ['activate', 42]);
  assert.ok(lost.sent.every(([, active]) => active === 42), 'no key went while another app was active');
  const key = chromeNotActive(nothingHasFocus);
  await key.host.execute({ action: 'press', keys: 'enter' }, CHROME, {});
  assert.deepEqual(key.sent, [['activate', 42], ['key:enter', 42]]);
});

test('with working behind on, such a window is typed into where it is, and nothing is posted to the active app', async () => {
  const fake = chromeNotActive(desktopHasFocus, { behind: true });
  const done = await fake.host.execute(typed, CHROME, {});
  assert.equal(done.ok, true, done.detail);
  assert.deepEqual(fake.sent, [['textBehind', 500], ['keyBehind:enter', 500]]);
});

test('the driver says who is active when the window it gives is another app’s, and cuts no character in two', () => {
  const mac = source('native/jester-driver/src/mac.rs');
  assert.match(mac, /if let Some\(active\) = active\.filter\(\|&active\| active != window\.pid\) \{\n\s+reply\["active"\] = app_info\(active\);/);
  // Typed text goes twenty UTF-16 units to an event: never half an emoji (protocol.rs utf16_chunks, tested there).
  assert.equal((mac.match(/crate::protocol::utf16_chunks\(&units, UNICODE_CHUNK\)/g) || []).length, 2);
  assert.doesNotMatch(mac, /units\.chunks\(UNICODE_CHUNK\)/);
});

// ---------------------------------------------------------------------------------------------------------------
// What a step changed
// ---------------------------------------------------------------------------------------------------------------

test('a change that’s only figures is a change; a clock’s still isn’t', () => {
  const shop = (label) => ({ app: { pid: 1, name: 'Shop' }, window: { title: 'Shop' }, elements: [{ id: 0, role: 'button', label: 'Add to cart' }, { id: 1, role: 'link', label }] });
  // Until 2026-12-11: "Nothing on screen changed." So Add to cart was pressed again.
  assert.deepEqual(screenChanges(shop('Cart (1)'), shop('Cart (2)')), { changed: true, summary: 'Changed: link "Cart (2)".' });
  const calculator = (label) => ({ app: { pid: 2, name: 'Calculator' }, window: { title: 'Calculator' }, elements: [{ id: 0, role: 'text', label }, { id: 1, role: 'button', label: '8' }] });
  assert.equal(screenChanges(calculator('0'), calculator('8')).changed, true);
  assert.equal(screenChanges(calculator('8'), calculator('80')).changed, true, 'three digits pressed ended a task as getting nowhere');
  assert.equal(screenChanges(shop('Zoom 100%'), shop('Zoom 110%')).changed, true);
  for (const [was, now] of [['10:41', '10:42'], ['Updated 10:41 AM', 'Updated 10:42 AM'], ['0:41 / 3:20', '0:42 / 3:20'], ['1:02:33.5', '1:02:34.1']]) {
    assert.equal(screenChanges(shop(was), shop(now)).changed, false, `${was} → ${now} is time passing`);
  }
  assert.equal(screenChanges(shop('Cart (2)'), shop('Cart (2)')).changed, false);
});

// ---------------------------------------------------------------------------------------------------------------
// Opening an app
// ---------------------------------------------------------------------------------------------------------------

/** A Mac with iTerm installed and not running. iTerm.app runs as "iTerm2" (its CFBundleName), as on the user's Mac. */
function macWithITerm({ comesForward = true } = {}) {
  const running = [{ name: 'Code', pid: 1, path: '/Applications/Visual Studio Code.app' }];
  const seen = { front: 'Code', looks: 0 };
  const runner = createVoiceRunner({
    driver: {
      call: async (cmd) => {
        if (cmd === 'frontmost') {
          seen.looks += 1;
          return { app: { name: seen.front } };
        }
        return cmd === 'apps' ? { apps: running } : {};
      }
    },
    dispatch: async () => ({ ok: true, label: '', detail: '' }),
    canPost: () => true,
    onJester: () => undefined,
    run: async (file, args) => {
      if (file === 'open' && args[0] === '-a' && comesForward) {
        running.push({ name: 'iTerm2', pid: 9, path: args[1] });
        seen.front = 'iTerm2';
      }
      return '';
    },
    installed: () => [{ name: 'iTerm', path: '/Applications/iTerm.app' }, { name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app' }],
    platform: 'darwin',
    wait: async () => undefined
  });
  return { runner, seen };
}

test('an app that runs under another name than its file’s is known when it comes forward', async () => {
  // Until 2026-12-11: opened, came forward, and "iTerm didn’t come to the front."
  assert.deepEqual(await macWithITerm().runner.openApp('iTerm'), { ok: true, text: 'Opening iTerm' });
  // One that isn't installed is said to be missing; one that is, and doesn't come forward, isn't, and having
  // to start is given three times as long to.
  const none = await macWithITerm().runner.openApp('Nonesuch');
  assert.deepEqual(none, { ok: false, text: 'No app called “Nonesuch” is installed.', missing: true });
  const slow = macWithITerm({ comesForward: false });
  assert.deepEqual(await slow.runner.openApp('iTerm'), { ok: false, text: 'iTerm didn’t come to the front.' });
  assert.equal(slow.seen.looks, 100);
});

test('a planned open that didn’t come forward in time is looked at, not written off as an app that isn’t there', async () => {
  const requests = [];
  const replies = [
    { task: 'Opening iTerm', say: 'iTerm is open.', steps: [{ label: 'Open iTerm', action: 'open_app', name: 'iTerm' }] },
    { action: { action: 'finish', say: 'iTerm is open.', success: true } }
  ];
  const model = async (request) => (requests.push(request), { json: replies.shift() });
  const screen = { snapshot: 1, app: { name: 'iTerm2', pid: 9 }, window: { title: 'zsh' }, elements: [{ id: 0, role: 'textarea', label: 'shell', value: '' }] };
  const host = { observe: async () => ({ ok: true, snapshot: screen }), execute: async () => ({ ok: false, front: false, detail: 'iTerm didn’t come to the front.' }) };
  const phases = [];
  const result = await runPlannedAgent({ goal: 'open iTerm', host, model, confirm: async () => assert.fail('nothing to ask'), onStep: (step) => phases.push(step.phase), platform: 'darwin' });
  // Until 2026-12-11 every failure to open was "app_missing": the model never looked, the new plan gave the same
  // step back, and the task ended on an app that was by then in front.
  assert.equal(result.ok, true, result.say);
  assert.equal(requests.length, 2);
  assert.match(JSON.parse(requests[1].prompt).lastResult.detail, /didn’t come to the front/);
  assert.equal(phases.includes('replanning'), false);
});

// ---------------------------------------------------------------------------------------------------------------
// Shortcuts
// ---------------------------------------------------------------------------------------------------------------

test('a plus is a key: “cmd++” and “cmd+plus” are shortcuts, shown as they’re printed', () => {
  const zoom = { kind: 'key', key: 'equal', modifiers: ['cmd', 'shift'] };
  for (const keys of ['cmd+plus', 'cmd++', 'Cmd + +', 'command+plus']) assert.deepEqual(parseShortcut(keys), zoom, keys);
  assert.deepEqual(parseShortcut('+'), { kind: 'key', key: 'equal', modifiers: ['shift'] }, 'a plus alone is typed as a plus, not as equals');
  assert.deepEqual(parseShortcut('ctrl+shift++'), { kind: 'key', key: 'equal', modifiers: ['ctrl', 'shift'] });
  assert.deepEqual(parseShortcut('cmd+='), { kind: 'key', key: 'equal', modifiers: ['cmd'] });
  assert.deepEqual(parseShortcut('cmd+spacebar'), { kind: 'key', key: 'space', modifiers: ['cmd'] });
  for (const keys of ['cmd+', 'cmd+shift', 'a+b', 'cmd+plus+a', '']) assert.equal(parseShortcut(keys), null, keys);
  assert.equal(describePlan(zoom, 'darwin'), '⌘+');
  assert.equal(describePlan(zoom, 'win32'), 'Win++');
  assert.equal(describePlan(parseShortcut('cmd+minus'), 'darwin'), '⌘-');
  assert.equal(describePlan(parseShortcut('cmd+,'), 'darwin'), '⌘,', 'the pill said ⌘COMMA');
});

test('the real assistant reads the screen ahead for voice-runner, through its own host and driver', async () => {
  const calls = [];
  const assistant = createAssistant({
    ...base,
    driver: { call: (cmd) => { calls.push(cmd); return Promise.resolve({}); } },
    activate: async () => undefined,
    listen: () => undefined,
    prompt: { show: () => undefined, hide: () => undefined },
    armMs: 0
  });
  assert.equal(typeof assistant.readAhead, 'function');
  assistant.readAhead({ force: true });
  for (let i = 0; i < 20 && !calls.length; i += 1) await tick();
  assert.ok(calls.length > 0, 'the read ahead reached the driver');
});
