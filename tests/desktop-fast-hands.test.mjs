/**
 * Jester's hands made quicker after OpenAI's Skydive (2026-12-14): where a task's time goes (step-clock.js), the screen
 * watched after a step rather than slept on, no idle beats around a plan, steps done as the model writes them, and the
 * user taking over by moving the mouse.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStepClock, took } from '../desktop/src/main/agent/step-clock.js';

test('the step clock splits a task into reading, thinking, doing and the user’s answers', () => {
  let at = 1000;
  const clock = createStepClock(() => at);
  const mark = (phase, ms = 0) => {
    at += ms;
    return clock.mark({ phase });
  };
  assert.deepEqual(mark('planning'), {});
  assert.deepEqual(mark('plan', 900), { model: 900 }, 'the planner');
  assert.deepEqual(mark('step', 5), {});
  assert.deepEqual(mark('thinking'), {});
  assert.deepEqual(mark('seen', 40), { read: 40 });
  assert.deepEqual(mark('task', 1100), { model: 1100 }, 'the answer ends at what it led to');
  assert.deepEqual(mark('acting'), {});
  assert.deepEqual(mark('acted', 300), { act: 300 });
  // A sensitive step: asked first, then done. The wait is the user's, not the step's.
  assert.deepEqual(mark('thinking'), {});
  assert.deepEqual(mark('seen', 0), { read: 0 });
  assert.deepEqual(mark('asking', 800), { model: 800 });
  assert.deepEqual(mark('acting', 2000), { you: 2000 });
  assert.deepEqual(mark('acted', 200), { act: 200 });
  // The last answer (a finish) led to no step: it ends with the summary.
  mark('thinking');
  mark('seen', 30);
  at += 700;
  assert.equal(clock.summary(), '6.1 s: thinking 3.5 s, reading 70 ms, doing 500 ms, your answers 2.0 s');
  assert.deepEqual(clock.totals(), { total: 6075, read: 70, model: 3500, act: 500, you: 2000 });
});

test('times read as the log says them', () => {
  assert.equal(took(45.4), '45 ms');
  assert.equal(took(999), '999 ms');
  assert.equal(took(1000), '1.0 s');
  assert.equal(took(12345), '12.3 s');
  assert.equal(took(-5), '0 ms');
});

// Watch, don't wait (host.js WATCH): Skydive's model "keeps watching while it acts". Jester's hands read the screen
// soon after a step and again until it holds still, rather than sleeping a set time and reading it once.

import { createDesktopHost, WATCH } from '../desktop/src/main/agent/host.js';
import { screenShape } from '../desktop/src/main/agent/screen.js';

/** A fake driver: every call kept, each answered by its entry (a value, a function of the params, or an Error). */
function fakeDriver(answers = {}) {
  const calls = [];
  return {
    calls,
    driver: {
      call: async (cmd, params) => {
        calls.push([cmd, params]);
        const answer = answers[cmd];
        if (typeof answer === 'function') return answer(params, calls);
        if (answer instanceof Error) throw answer;
        return answer ?? {};
      }
    }
  };
}

/** A host on a clock that only moves when it waits (the time a wait or a read takes, as on a real Mac). */
function clocked(driver, extra = {}) {
  const clock = { at: 0, waits: [], hidden: 0 };
  const host = createDesktopHost({
    driver,
    activate: async () => undefined,
    openApp: async () => ({ ok: true, text: '' }),
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true }),
    wait: async (ms) => {
      clock.waits.push(ms);
      clock.at += ms;
    },
    quietly: async (task) => {
      clock.hidden += 1;
      return task();
    },
    now: () => clock.at,
    platform: 'darwin',
    ...extra
  });
  return { host, clock };
}

const screen = (title, labels, extra = {}) => ({ snapshot: 1, app: { name: 'Google Chrome', pid: 7 }, window: { title }, elements: labels.map((label, id) => ({ id, role: 'link', label })), ...extra });
const OLD_PAGE = screen('New Tab', ['Gmail', 'Images']);

test('a link opened is watched until its page has come and stopped changing, not given a fixed 1.2 s', async () => {
  // A slow page: the old one for a second, then the title, then results arriving, then still.
  const slow = [OLD_PAGE, OLD_PAGE, OLD_PAGE, OLD_PAGE, screen('ramen - Google Search', []), screen('ramen - Google Search', ['Sip Ramen']), screen('ramen - Google Search', ['Sip Ramen', 'Ramen Boy', 'Kizuki'])];
  const { driver } = fakeDriver({ snapshot: () => (slow.length > 1 ? slow.shift() : slow[0]) });
  const { host, clock } = clocked(driver);
  const opened = await host.execute({ action: 'open_url', url: 'https://www.google.com/search?q=ramen' }, OLD_PAGE);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.snapshot.elements.map((element) => element.label), ['Sip Ramen', 'Ramen Boy', 'Kizuki'], 'the whole page, never half of it');
  assert.ok(clock.at > 1200 && clock.at < WATCH.page.settle, `${clock.at} ms`);

  // A quick page is the next step's as soon as it's still.
  const quick = [screen('Hermes - Google Search', ['Hermes Agent'])];
  const { host: fast, clock: fastClock } = clocked(fakeDriver({ snapshot: () => quick[0] }).driver);
  const done = await fast.execute({ action: 'open_url', url: 'https://www.google.com/search?q=hermes' }, OLD_PAGE);
  assert.equal(done.snapshot.window.title, 'Hermes - Google Search');
  assert.ok(fastClock.at < 1200, `${fastClock.at} ms, not 1.2 s`);
});

test('a song’s clock ticking doesn’t keep a watch going: what settles is the screen’s shape', async () => {
  let tick = 0;
  const playing = (extra = []) => ({ snapshot: 2, app: { name: 'Spotify', pid: 9 }, window: { title: 'Spotify' }, elements: [{ id: 0, role: 'slider', label: 'Playback position', value: `0:${String(10 + (tick += 1)).padStart(2, '0')}` }, { id: 1, role: 'button', label: 'Pause' }, ...extra] });
  assert.equal(screenShape(playing()), screenShape(playing()), 'a value changing is no change of shape');
  assert.notEqual(screenShape(playing()), screenShape(playing([{ id: 2, role: 'row', label: 'Queue' }])));

  const before = playing();
  const { driver } = fakeDriver({
    snapshot: () => playing([{ id: 2, role: 'row', label: 'Queue' }]),
    frontmost: { app: { pid: 9 } },
    act: (params) => (params.action === 'press' ? { via: 'press' } : {}),
    glance: { allowed: false }
  });
  const { host, clock } = clocked(driver);
  const clicked = await host.execute({ action: 'click', id: 1 }, before, { verify: true });
  assert.equal(clicked.changed, true);
  assert.ok(clock.at < 600, `settled in ${clock.at} ms despite the clock`);
});

test('an app just opened, with no window yet, is watched until one comes', async () => {
  let looks = 0;
  const { driver } = fakeDriver({
    snapshot: () => {
      looks += 1;
      if (looks <= 4) throw new Error('Spotify has no window on screen to read');
      return { snapshot: 3, app: { name: 'Spotify', pid: 9 }, window: { title: 'Spotify' }, elements: [{ id: 0, role: 'searchfield', label: 'Search' }] };
    }
  });
  const { host } = clocked(driver);
  const opened = await host.execute({ action: 'open_app', name: 'Spotify' }, OLD_PAGE);
  assert.equal(opened.ok, true);
  assert.equal(opened.snapshot?.app.name, 'Spotify', 'not "nothing changed" while it had no window');
});

test('the pill doesn’t blink for each look: looks between are taken with the overlays up, a failed one again hidden', async () => {
  const { driver } = fakeDriver({ snapshot: () => screen('Hermes - Google Search', ['Hermes Agent']) });
  const { host, clock } = clocked(driver);
  await host.execute({ action: 'open_url', url: 'https://example.com' }, OLD_PAGE);
  assert.equal(clock.hidden, 0, 'no look hid them');

  let failed = 0;
  const flaky = fakeDriver({
    snapshot: () => {
      // The first look, with the overlays up, fails as reads once did under them (README): taken again hidden.
      if ((failed += 1) === 1) throw new Error('Google Chrome has no window on screen to read');
      return screen('Hermes - Google Search', ['Hermes Agent']);
    }
  });
  const { host: careful, clock: carefulClock } = clocked(flaky.driver);
  const opened = await careful.execute({ action: 'open_url', url: 'https://example.com' }, OLD_PAGE);
  assert.equal(opened.snapshot.window.title, 'Hermes - Google Search');
  assert.equal(carefulClock.hidden, 1, 'only the read that failed was taken again with them hidden');
});
