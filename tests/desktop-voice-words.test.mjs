/**
 * Words for quick things, with no model (from Freefall, 2026-12-17): how far a scroll goes ("a bit", "three times",
 * "half a page"), "again" and "a little more" a moment after one, a browser's page keys only in a browser, and
 * "stop" said the ways people say it when a task goes wrong.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scrollPixels } from '../desktop/src/main/os-actions.js';
import { browserOnly, isBrowser, parseCommand, parseScroll, normalize, repeatWords } from '../desktop/src/main/voice-commands.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';

const parse = (text, platform = 'darwin') => parseCommand(text, { apps: ['Safari', 'Google Chrome', 'Notes', 'Visual Studio Code'], platform });

test('how far a scroll goes is said with it: a bit, a lot, times, pages', () => {
  assert.deepEqual(parse('Scroll down a bit.'), { kind: 'scroll', way: 'down', size: 1 / 3, amount: 'a bit' });
  assert.deepEqual(parse('scroll up a little'), { kind: 'scroll', way: 'up', size: 1 / 3, amount: 'a bit' });
  assert.deepEqual(parse('scroll down a lot'), { kind: 'scroll', way: 'down', size: 8 / 3, amount: 'a lot' });
  assert.deepEqual(parse('Scroll down three times'), { kind: 'scroll', way: 'down', size: 3, amount: '3 times' });
  assert.deepEqual(parse('scroll up twice'), { kind: 'scroll', way: 'up', size: 2, amount: '2 times' });
  assert.deepEqual(parse('scroll down 4'), { kind: 'scroll', way: 'down', size: 4, amount: '4 times' });
  assert.deepEqual(parse('Page down.'), { kind: 'scroll', way: 'down', pages: 1, amount: 'a page' });
  assert.deepEqual(parse('scroll down a page'), { kind: 'scroll', way: 'down', pages: 1, amount: 'a page' });
  assert.deepEqual(parse('scroll up half a page'), { kind: 'scroll', way: 'up', pages: 0.5, amount: 'half a page' });
  assert.deepEqual(parse('go down two pages'), { kind: 'scroll', way: 'down', pages: 2, amount: '2 pages' });
  assert.deepEqual(parse('scroll two pages up'), { kind: 'scroll', way: 'up', pages: 2, amount: '2 pages' });
  assert.deepEqual(parse('a page down'), { kind: 'scroll', way: 'down', pages: 1, amount: 'a page' });
  assert.deepEqual(parse('another page'), { kind: 'scroll', way: '', pages: 1, amount: 'another page' });
  assert.deepEqual(parse('please scroll down a bit'), { kind: 'scroll', way: 'down', size: 1 / 3, amount: 'a bit' });
  // Plain, as it always was: the gesture's own scroll, at the user's scroll size.
  assert.deepEqual(parse('scroll down'), { kind: 'action', action: 'SCROLL_DOWN' });
  assert.deepEqual(parse('scroll up some more'), { kind: 'action', action: 'SCROLL_UP' });
  // Not scrolls.
  assert.equal(parse('turn it up a bit').kind === 'scroll', false);
  assert.equal(parse('go up').kind, 'unknown');
  assert.equal(parse('go down a lot').kind, 'unknown', 'only "scroll" takes a size; "go" and "move" take pages');
  assert.equal(parse('scroll down forty times').kind, 'unknown', 'too many to be meant');
  assert.equal(parse('scroll down twenty pages').kind, 'unknown');
  assert.equal(parseScroll('the volume up'), null);
  assert.equal(parse('page down', 'win32').kind, 'scroll');
  assert.deepEqual(parse('press page down'), { kind: 'press', key: 'pagedown', modifiers: [] }, 'the key, said as a key, is still the key');
});

test('“again”, “more”, “a little more” are words for once more; talk with them in isn’t', () => {
  for (const words of ['again', 'Again.', 'once more', 'one more time', 'keep going', 'keep scrolling', 'Keep scrolling down', 'more', 'some more', 'scroll more', 'do it again', 'Jester, again', 'more please']) {
    assert.deepEqual(repeatWords(words), { scale: 1 }, words);
  }
  assert.equal(repeatWords('continue'), null, 'a task’s word, never a scroll’s');
  for (const words of ['a little more', 'a bit more', 'little more', 'just a little more', 'a tiny bit more']) assert.deepEqual(repeatWords(words), { scale: 0.5 }, words);
  for (const words of ['tell me more', 'more about that', 'again and again', 'once upon a time', 'a little more salt']) assert.equal(repeatWords(words), null, words);
});

test('a browser is known by name, channels and Windows program names included', () => {
  for (const app of ['Google Chrome', 'Google Chrome Canary', 'Safari', 'Safari Technology Preview', 'Arc', 'Firefox', 'Firefox Developer Edition', 'Microsoft Edge', 'msedge.exe', 'chrome', 'Brave Browser', 'Opera', 'Vivaldi', 'Orion']) assert.equal(isBrowser(app), true, app);
  for (const app of ['Code', 'Visual Studio Code', 'Finder', 'Terminal', 'Mail', 'Xcode', 'Arcade', 'Notes', '', null]) assert.equal(isBrowser(app), false, String(app));
  assert.equal(browserOnly(parse('reload')), true);
  assert.equal(browserOnly(parse('go back')), true);
  assert.equal(browserOnly(parse('go forward')), true);
  assert.equal(browserOnly(parse('new tab')), true);
  assert.equal(browserOnly(parse('find')), true);
  assert.equal(browserOnly(parse('undo')), false, 'undo is every app’s');
  assert.equal(browserOnly(parse('next tab')), false);
});

test('stop, said any of the ways, is a cancel; a sentence with stop in it isn’t', () => {
  for (const words of ['stop', 'Stop stop.', 'stop, stop, stop', 'please stop', 'Stop please.', 'cancel that', 'cancel it', 'abort', 'halt', 'never mind', 'no wait stop', 'okay stop', 'stop now', 'stop it', 'Jester, stop.']) {
    assert.deepEqual(parse(words), { kind: 'cancel' }, words);
  }
  assert.deepEqual(parse('stop the music'), { kind: 'action', action: 'PLAY_PAUSE' }, 'the music’s');
  assert.equal(parse('bus stop').kind, 'unknown');
  assert.equal(parse('cancel my meeting').kind, 'unknown');
  assert.equal(normalize('Stop, please!'), 'stop');
});

/** A STOP regex as written in a source file: neither is exported, and both must say the same of a task's stop. */
function stopIn(file) {
  const source = fs.readFileSync(new URL(`../desktop/src/main/${file}`, import.meta.url), 'utf8');
  const written = source.match(/^const STOP = \/(.+)\/i;$/m);
  assert.ok(written, `${file} has its STOP`);
  return new RegExp(written[1], 'i');
}

test('the assistant and the conversation hear the wider stop, as a whole sentence only', () => {
  for (const file of ['assistant.js', 'conversation.js']) {
    const STOP = stopIn(file);
    for (const words of ['stop', 'Stop.', 'stop stop', 'Stop, stop, stop!', 'stop please', 'Please stop.', 'please, stop', 'cancel', 'abort', 'Abort!', 'halt', 'never mind', 'nevermind', 'no, stop', 'wait, stop', 'no no stop', 'okay stop', 'hey Jester, stop', 'stop now', 'stop that', 'stop it', 'that’s enough', "that's enough", 'stop, cancel']) {
      assert.equal(STOP.test(words), true, `${file}: ${words}`);
    }
    for (const words of ['stop the music', 'bus stop', 'don’t stop', 'stop the timer', 'cancel my meeting', 'never mind the weather, what time is it', 'no', 'wait', 'please', 'abort mission control', 'stop it’s fine', 'keep going']) {
      assert.equal(STOP.test(words), false, `${file}: ${words}`);
    }
  }
  const talking = stopIn('conversation.js');
  for (const words of ['shut up', 'be quiet', 'quiet please', 'please be quiet', 'stop talking', 'stop talking please']) assert.equal(talking.test(words), true, words);
  // The assistant hears these only over a task or a question: there they stop it.
  const tasks = stopIn('assistant.js');
  for (const words of ['cancel that', 'Cancel it.', 'forget it', 'forget that', 'stop, cancel that', 'never mind that']) assert.equal(tasks.test(words), true, `assistant.js: ${words}`);
});

test('“cancel that” and “forget that” just after he’s done something take it back: the conversation doesn’t hush them', () => {
  // Said in the 1.2 s after "Got it. I'll remember that." or "Reminder set for 5", a STOP is only a hush, and what
  // was just done would stay done. They go on to the turn, where forgetIt or his model takes it back.
  const STOP = stopIn('conversation.js');
  for (const words of ['cancel that', 'Cancel it.', 'cancel this', 'cancel everything', 'forget that', 'forget it', 'never mind that', 'stop, cancel that', 'no, cancel that']) assert.equal(STOP.test(words), false, words);
});

/** A runner whose clock, front app and window are the test's; what was scrolled and dispatched is kept. */
function rig({ front = 'Google Chrome', windowHeight = 1000, assistant = null, browser = null, machine = null } = {}) {
  const scrolls = [];
  const keys = [];
  const dispatched = [];
  const state = { front, windowHeight, at: 1_000_000, pointer: { x: 600, y: 400 } };
  const runner = createVoiceRunner({
    driver: {
      call: async (cmd, params) => {
        if (cmd === 'frontmost') return { app: { name: state.front, pid: 5 }, ...(state.windowHeight ? { window: { title: 'x', bounds: { x: 0, y: 0, w: 1200, h: state.windowHeight } } } : {}) };
        if (cmd === 'cursor') return state.pointer;
        if (cmd === 'apps') return { apps: [{ name: 'Safari', pid: 6, path: '/Applications/Safari.app' }] };
        if (cmd === 'scroll') scrolls.push(params);
        if (cmd === 'key') keys.push(params);
        return {};
      }
    },
    dispatch: async (action) => {
      dispatched.push(action);
      return { ok: true, label: `did ${action}`, detail: '', plan: action.startsWith('SCROLL_') ? { kind: 'scroll', dy: action === 'SCROLL_UP' ? 500 : -500 } : { kind: 'media' } };
    },
    canPost: () => true,
    onJester: () => undefined,
    run: async (file, args) => (file === 'open' && args[0] === '-a' ? ((state.front = args[1].split('/').pop().replace(/\.app$/, '')), '') : ''),
    installed: () => [{ name: 'Safari', path: '/Applications/Safari.app' }, { name: 'Notes', path: '/System/Applications/Notes.app' }],
    platform: 'darwin',
    wait: async () => undefined,
    displays: () => [{ id: 1, primary: true, internal: true, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 34, width: 1512, height: 900 } }],
    assistant,
    browser,
    machine,
    now: () => state.at
  });
  const said = async (text) => (await runner.run(text)).outcome;
  return { runner, said, scrolls, keys, dispatched, state, pass: (ms) => (state.at += ms) };
}

test('a scroll goes as far as said: a third of a plain one, eight thirds, times, and a page of the front window', async () => {
  const { said, scrolls } = rig();
  const plain = scrollPixels();
  assert.deepEqual(await said('scroll down a bit'), { ok: true, text: 'Scroll down a bit' });
  assert.deepEqual(await said('scroll up a lot'), { ok: true, text: 'Scroll up a lot' });
  assert.deepEqual(await said('scroll down three times'), { ok: true, text: 'Scroll down 3 times' });
  assert.deepEqual(await said('page down'), { ok: true, text: 'Scroll down a page' });
  assert.deepEqual(await said('scroll up half a page'), { ok: true, text: 'Scroll up half a page' });
  assert.deepEqual(await said('scroll down two pages'), { ok: true, text: 'Scroll down 2 pages' });
  assert.deepEqual(scrolls, [
    { dy: -Math.round(plain / 3), unit: 'pixel' },
    { dy: Math.round((plain * 8) / 3), unit: 'pixel' },
    { dy: -plain * 3, unit: 'pixel' },
    { dy: -850, unit: 'pixel' },
    { dy: 425, unit: 'pixel' },
    { dy: -1700, unit: 'pixel' }
  ]);
});

test('with no front window to measure, a page is most of the screen', async () => {
  const { said, scrolls } = rig({ windowHeight: 0 });
  await said('scroll down a page');
  assert.deepEqual(scrolls, [{ dy: -Math.round(900 * 0.85), unit: 'pixel' }]);
});

test('“again” a moment after a scroll scrolls again; “a little more” half as far; later it’s only words', async () => {
  const { runner, said, scrolls, pass } = rig();
  assert.equal(await runner.knows('again'), false, 'nothing done yet');
  await said('scroll down a page');
  pass(3000);
  assert.equal(await runner.knows('keep going'), true);
  assert.deepEqual(await said('again'), { ok: true, text: 'Scroll down again' });
  pass(3000);
  assert.deepEqual(await said('a little more'), { ok: true, text: 'Scroll down a little more' });
  pass(3000);
  await said('keep scrolling');
  assert.deepEqual(scrolls.map((scroll) => scroll.dy), [-850, -850, -425, -425], 'the half, kept as the last scroll, is what goes again');
  // "Another page" goes the way the last one went.
  await said('scroll up a bit');
  await said('another page');
  assert.equal(scrolls.at(-1).dy, 850);
  pass(16000);
  assert.equal(await runner.knows('again'), false, 'past 15 seconds');
  const late = await said('again');
  assert.equal(late.ok, false);
  assert.equal(scrolls.length, 6, 'nothing scrolled');
});

test('a plain scroll goes again at the user’s own size; the volume, the next tab and the next song go again too', async () => {
  const { said, scrolls, dispatched, pass } = rig();
  await said('scroll down');
  pass(1000);
  await said('a little more');
  assert.deepEqual(dispatched, ['SCROLL_DOWN']);
  assert.deepEqual(scrolls, [{ dy: -250, unit: 'pixel' }], 'half of the 500 its plan gave');
  await said('turn the volume up');
  await said('again');
  await said('next tab');
  await said('once more');
  await said('next song');
  await said('more');
  assert.deepEqual(dispatched.slice(1), ['VOLUME_UP', 'VOLUME_UP', 'TAB_NEXT', 'TAB_NEXT', 'MEDIA_NEXT', 'MEDIA_NEXT']);
});

test('the brightness a notch goes again, and by half for “a little more”', async () => {
  const changes = [];
  const machine = { change: async (request) => (changes.push(request), { ok: true, text: `Brightness ${request.to}` }), clear: async () => '' };
  const { said, pass } = rig({ machine });
  await said('turn the brightness on my mac up by 20');
  pass(2000);
  await said('a bit more');
  await said('again');
  assert.deepEqual(changes, [
    { setting: 'brightness', to: 'up', by: 20 },
    { setting: 'brightness', to: 'up', by: 10 },
    { setting: 'brightness', to: 'up', by: 10 }
  ]);
});

test('a gesture’s quick action, told to the runner, is what “again” repeats', async () => {
  const { runner, said, dispatched } = rig();
  runner.quickDone('VOLUME_DOWN');
  runner.quickDone('SLEEP');
  await said('again');
  assert.deepEqual(dispatched, ['VOLUME_DOWN']);
});

test('a task that ended on a scroll is scrolled again by “again”, a page at a time', async () => {
  const assistant = { ready: async () => true, running: false, cancel() {}, run: async () => ({ ok: true, text: 'Scrolled to the reviews.', trace: [{ action: { action: 'click', id: 3 } }, { action: { action: 'scroll', direction: 'down' }, app: 'Safari' }] }) };
  const { said, scrolls, pass } = rig({ assistant });
  await said('scroll to the reviews on this page');
  pass(4000);
  assert.deepEqual(await said('again'), { ok: true, text: 'Scroll down again' });
  assert.deepEqual(scrolls, [{ dy: -850, unit: 'pixel' }]);
});

test('“keep going” with a task that didn’t get done is that task again, a scroll since or not; “again” is the scroll', async () => {
  const goals = [];
  const assistant = { ready: async () => true, running: false, cancel() {}, run: async (goal) => (goals.push(goal), { ok: false, text: 'The button never came up.' }) };
  const { said, scrolls, pass } = rig({ assistant });
  await said('scroll down a bit');
  pass(1000);
  await said('print the document in front');
  pass(1000);
  await said('keep going');
  assert.deepEqual(goals, ['print the document in front', 'print the document in front'], 'the failed task, again');
  assert.equal(scrolls.length, 1, 'no scroll');
  // Looked over, then gone on with: the task, not another scroll.
  await said('scroll down a bit');
  pass(1000);
  await said('keep going');
  assert.equal(goals.length, 3, 'the task again');
  assert.equal(scrolls.length, 2, 'not scrolled again');
  await said('scroll down a bit');
  pass(1000);
  await said('again');
  assert.equal(scrolls.length, 4, '“again” is the scroll’s');
  assert.equal(goals.length, 3);
});

test('“continue” a moment after a scroll goes on with Chrome’s paused task, with its words', async () => {
  const handed = [];
  const browser = { claims: async () => true, linked: async () => true, run: async (text) => (handed.push(text), { ok: false, text: 'Paused: sign in first' }) };
  const { said, scrolls, pass } = rig({ browser });
  await said('book a table at Nopa');
  pass(3000);
  await said('scroll down');
  pass(2000);
  await said('continue');
  assert.deepEqual(handed, ['book a table at Nopa', 'continue']);
  assert.equal(scrolls.length, 0, 'the plain scroll was dispatch’s, and nothing scrolled again');
});

test('“again” is the last thing said: a command since the scroll lets it go', async () => {
  const goals = [];
  const assistant = { ready: async () => true, running: false, cancel() {}, run: async (goal) => (goals.push(goal), { ok: true, text: 'Done.' }) };
  const { runner, said, scrolls, dispatched, pass } = rig({ assistant });
  await said('scroll down');
  pass(2000);
  await said('go back');
  pass(2000);
  assert.equal(await runner.knows('again'), false);
  await said('again');
  assert.deepEqual(dispatched, ['SCROLL_DOWN', 'HISTORY_BACK'], 'no second scroll');
  assert.deepEqual(scrolls, []);
  assert.deepEqual(goals, ['again'], 'the assistant’s, which keeps the last few commands for “again”');
  // A task handed on lets it go too.
  await said('scroll down a bit');
  await said('print the document in front');
  pass(1000);
  assert.equal(await runner.knows('more'), false);
});

test('over a task at work, “keep going” is neither known nor a scroll that stops it', async () => {
  let cancels = 0;
  const assistant = { ready: async () => true, running: false, cancel() { cancels += 1; this.running = false; }, run: async () => ({ ok: true, text: 'Done.' }) };
  const { runner, said, scrolls, pass } = rig({ assistant });
  await said('scroll down a bit');
  pass(3000);
  // A task begun some other way (his brain's own tool), now at work.
  assistant.running = true;
  assert.equal(await runner.knows('keep going'), false);
  assert.equal(await runner.knows('again'), false);
  await said('again');
  assert.equal(scrolls.length, 1, 'not scrolled again');
  assert.equal(cancels, 1, 'a command said over a task still ends it, as before');
});

test('“cancel that” is a stop with a task at work, and the conversation’s to take back without one', async () => {
  const assistant = { ready: async () => true, running: false, cancel() { this.running = false; }, run: async () => ({ ok: true, text: 'Done.' }) };
  const { runner } = rig({ assistant });
  for (const words of ['cancel that', 'forget that', 'no, cancel it']) assert.equal(await runner.knows(words), false, words);
  for (const words of ['stop', 'never mind', 'abort', 'stop stop']) assert.equal(await runner.knows(words), true, words);
  assistant.running = true;
  for (const words of ['cancel that', 'forget that', 'no, cancel it']) assert.equal(await runner.knows(words), true, words);
});

test('a page goes to the window in front, even with the pointer off it', async () => {
  const { said, scrolls, state } = rig();
  await said('page down');
  assert.deepEqual(scrolls.at(-1), { dy: -850, unit: 'pixel' }, 'the pointer over it: where it is');
  // The pointer resting on the other screen: the wheel goes to the front window's middle, as the page key did.
  state.pointer = { x: 2400, y: 300 };
  await said('page down');
  assert.deepEqual(scrolls.at(-1), { x: 600, y: 500, dy: -850, unit: 'pixel' });
  await said('again');
  assert.deepEqual(scrolls.at(-1), { x: 600, y: 500, dy: -850, unit: 'pixel' }, 'a page again, aimed the same');
  // A pointer that can't be read: the window's middle too.
  state.pointer = null;
  await said('scroll up half a page');
  assert.deepEqual(scrolls.at(-1), { x: 600, y: 500, dy: 425, unit: 'pixel' });
  // A plain scroll, or a bit of one, is the wheel at the pointer, as a gesture's and "scroll down" always were.
  state.pointer = { x: 2400, y: 300 };
  await said('scroll down a bit');
  assert.equal(scrolls.at(-1).x, undefined);
});

test('reload, back, forward, new tab and find press a browser’s keys only with a browser in front', async () => {
  const goals = [];
  const assistant = { ready: async () => true, running: false, cancel() {}, run: async (goal) => (goals.push(goal), { ok: true, text: 'Done in Code.' }) };
  const handed = [];
  const browser = { claims: async () => true, linked: async () => true, run: async (text) => (handed.push(text), { ok: true, text: 'Done in Chrome.' }) };
  const chrome = rig({ assistant, browser });
  assert.deepEqual(await chrome.said('reload'), { ok: true, text: 'did RELOAD' });
  await chrome.said('go back');
  await chrome.said('find');
  assert.deepEqual(chrome.dispatched, ['RELOAD', 'HISTORY_BACK']);
  assert.deepEqual(chrome.keys, [{ key: 'f', modifiers: ['cmd'] }]);
  assert.deepEqual(goals, []);

  const code = rig({ front: 'Code', assistant, browser });
  for (const words of ['reload', 'go back', 'go forward', 'new tab', 'find']) assert.deepEqual(await code.said(words), { ok: true, text: 'Done in Code.' }, words);
  assert.deepEqual(code.dispatched, [], 'no ⌘R in VS Code');
  assert.deepEqual(code.keys, []);
  assert.deepEqual(goals, ['reload', 'go back', 'go forward', 'new tab', 'find'], 'the assistant’s, to do VS Code’s way');
  assert.deepEqual(handed, [], 'not the linked Chrome’s either');
  // Opened on the way, the browser is the one in front by then.
  const opened = rig({ front: 'Finder', assistant, browser });
  await opened.said('open Safari and reload');
  assert.deepEqual(opened.dispatched, ['RELOAD']);
  // Undo is every app’s.
  await code.said('undo');
  assert.deepEqual(code.keys, [{ key: 'z', modifiers: ['cmd'] }]);
});
