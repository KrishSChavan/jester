/** A yes kept as leave (common/allowed.js), followed through the places that ask: the pill, a task on the Mac, Chrome's link, forgetting it (2026-12-25). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { allowedList, appKeep, isAllowed, openKeep, withAllowed, withoutAllowed } from '../jester-extension/src/common/allowed.js';
import { runDesktopAgent } from '../desktop/src/main/agent/loop.js';
import { createChromeLink } from '../desktop/src/main/chrome-link.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';

const electron = `data:text/javascript,
  export const app = {}, BrowserWindow = {}, ipcMain = {};
  export const webContents = { getAllWebContents: () => [] };`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createAssistant } = await import('../desktop/src/main/assistant.js');

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** The list as main.js keeps it, in memory. */
function kept() {
  let list = [];
  return {
    has: (keep) => isAllowed(list, keep),
    add: (keep) => (list = withAllowed(list, keep, list.length)),
    forget: (words) => {
      const left = withoutAllowed(list, words);
      list = left.list;
      return left.gone.map(({ text }) => text);
    },
    get texts() { return allowedList(list).map(({ text }) => text); }
  };
}

function pill(allowed) {
  let clock = 100_000;
  const shown = [];
  const assistant = createAssistant({
    driver: { call: () => Promise.resolve({}) }, openApp: async () => ({ ok: true, text: '' }), activate: async () => undefined, openUrl: async () => undefined,
    dispatch: async () => ({ ok: true, detail: '' }), listen: () => undefined, prompt: { show: (text) => shown.push(text), hide: () => undefined },
    onVoice: () => undefined, allowed, platform: 'darwin', now: () => clock
  });
  // A task of Chrome's, asking on this pill (main.js: the link's onAsk).
  const answered = async (value, label, more) => {
    const answer = assistant.question(label, more);
    for (let n = 0; n < 50 && !assistant.asking; n++) await tick();
    clock += 2_000;
    assistant.answer(value);
    return answer;
  };
  return { assistant, shown, answered };
}

test('a task’s question: a yes is kept and never asked again, a no isn’t kept, and a question with nothing to keep is asked every time', async () => {
  const allowed = kept();
  const { assistant, shown, answered } = pill(allowed);
  const keep = openKeep('https://nytimes.com/');
  let over;
  void assistant.elsewhere('the practice questions', () => new Promise((resolve) => (over = resolve)));
  for (let n = 0; n < 50 && !over; n++) await tick();
  assert.equal(await answered(false, 'Open nytimes.com', { keep }), false);
  assert.deepEqual(allowed.texts, []);
  assert.equal(await answered(true, 'Open nytimes.com', { keep }), true);
  assert.deepEqual(allowed.texts, ['Open nytimes.com']);
  const before = shown.length;
  assert.equal(await assistant.question('Open nytimes.com', { keep }), true);
  assert.equal(shown.length, before, 'nothing on the screen');
  assert.equal(await answered(true, 'Send “hi” to Dad'), true);
  assert.equal(await answered(false, 'Send “hi” to Dad'), false, 'asked again');
  assert.deepEqual(allowed.texts, ['Open nytimes.com']);
  over({ ok: true, text: '' });
});

const SCREEN = { app: 'Safari', bundleId: 'com.apple.Safari', window: 'Start Page', pid: 9, elements: [{ id: 1, role: 'button', name: 'Reload' }] };

function visit(allowed, asked) {
  const done = [];
  const replies = [{ action: { action: 'open_url', url: 'https://unnamed.example/' } }, { action: { action: 'finish', say: 'It’s open.', success: true } }];
  return runDesktopAgent({
    goal: 'show me that page', platform: 'darwin', wait: async () => undefined, allowed: (keep) => allowed.has(keep),
    host: { observe: async () => ({ ok: true, snapshot: SCREEN }), execute: async (action) => (done.push(action.action), { ok: true }) },
    model: async () => ({ json: replies.shift() || { action: { action: 'finish', say: 'Done.', success: true } } }),
    confirm: async ({ label, keep }) => (asked.push(label), keep && allowed.add(keep), true)
  }).then((result) => ({ result, done }));
}

test('a task on the Mac asks about a site nobody named once, and not in the next task', async () => {
  const allowed = kept();
  const asked = [];
  const first = await visit(allowed, asked);
  assert.ok(first.done.includes('open_url'));
  assert.equal(asked.length, 1);
  const second = await visit(allowed, asked);
  assert.ok(second.done.includes('open_url'));
  assert.equal(asked.length, 1, 'allowed before');
});

test('Chrome’s question carries what a yes is kept as, and only something that may be kept', async () => {
  const seen = [];
  const link = createChromeLink({ send: () => true, version: '0.1.0', onAsk: async (label, more) => (seen.push(more), true) });
  link.connected('o', { browser: 1 });
  link.message({ type: 'hello', version: '0.5.1', settings: {} });
  link.task('do the practice questions');
  const keep = openKeep('https://nytimes.com/');
  link.message({ type: 'ask', id: 'a', label: 'Open nytimes.com', keep });
  link.message({ type: 'ask', id: 'b', label: 'Send it', keep: { key: '["send","dad"]', text: 'Send' } });
  link.message({ type: 'ask', id: 'c', label: 'Send it' });
  await tick();
  assert.deepEqual(seen.map((more) => more?.keep || null), [keep, null, null]);
});

test('“ask me again before you open nytimes.com” forgets it', async () => {
  const allowed = kept();
  allowed.add(openKeep('https://nytimes.com/'));
  allowed.add(appKeep('Spotify'));
  const tools = createTools({ allowed });
  assert.equal((await tools.call('forget_choice', { about: 'nytimes.com' })).ok, true);
  assert.deepEqual(allowed.texts, ['Open Spotify']);
  assert.equal((await tools.call('forget_choice', { about: 'nytimes.com' })).ok, false);
  // One list or the other: their music app stays Spotify.
  const gone = [];
  const both = createTools({ allowed, ways: { forget: async (about) => (gone.push(about), { ok: true, gone: [{ about: 'Music app', choice: 'Spotify' }] }) } });
  assert.match((await both.call('forget_choice', { about: 'Spotify', kind: 'allowed' })).text, /^Forgotten: Open Spotify\./);
  assert.deepEqual([allowed.texts, gone], [[], []]);
  assert.match((await both.call('forget_choice', { about: 'Spotify' })).text, /Music app: Spotify/);
});
