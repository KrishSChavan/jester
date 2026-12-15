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

// Steps done as the model writes them (stream-steps.js): each action of a reply the moment its object is whole.

import { followReply, wholeActions } from '../desktop/src/main/agent/stream-steps.js';

test('a reply still being written gives up each action as soon as its object is whole', () => {
  const reply = '{"task":"Typing hello","actions":[{"action":"click","id":3},{"action":"type","id":3,"text":"say \\"hi\\" {now}","enter":true}],"memory":{"subgoal":"done","facts":["action: {x}"]}}';
  const seen = [];
  for (let end = 0; end <= reply.length; end += 1) seen.push(wholeActions(reply.slice(0, end)).length);
  // None until the first closes, one until the second does, two after; the memory's braces and words aren't steps.
  const firstAt = reply.indexOf('}') + 1;
  assert.equal(seen[firstAt - 1], 0);
  assert.equal(seen[firstAt], 1);
  assert.equal(seen.at(-1), 2);
  assert.deepEqual(wholeActions(reply)[1], { action: 'type', id: 3, text: 'say "hi" {now}', enter: true }, 'braces and quotes in its text are text');
  assert.deepEqual(wholeActions('{"task":"x","action":{"action":"press","keys":"cmd+n"},"memory":{}}'), [{ action: 'press', keys: 'cmd+n' }]);
  assert.deepEqual(wholeActions('{"action":{"action":"ask","question":"Which?","options":["A","B"]}'), [{ action: 'ask', question: 'Which?', options: ['A', 'B'] }], 'an array inside one is its own');
  // "action" as a word in a value, or a key deeper down, is no step.
  assert.deepEqual(wholeActions('{"task":"the action: {\\"action\\":1}","memory":{"action":{"action":"click","id":1}}}'), []);
  assert.deepEqual(wholeActions('{"action":{"action":"cli'), []);
  assert.deepEqual(wholeActions(''), []);
});

test('a reply followed as it grows hands each action on once, in order, and stops at a restart', () => {
  const handed = [];
  const follow = followReply((action, index) => handed.push([index, action.action]));
  const reply = '{"actions":[{"action":"click","id":1},{"action":"press","keys":"enter"}]}';
  for (let end = 1; end <= reply.length; end += 7) follow.take('reply', reply.slice(0, end));
  follow.take('reply', reply);
  follow.take('reply', reply);
  assert.deepEqual(handed, [[0, 'click'], [1, 'press']]);
  // Started over (another model asked): nothing more comes of it.
  follow.take('reply', '{"actions":[{"action":"click","id":9}');
  assert.equal(follow.restarted(), true);
  assert.equal(follow.handed(), 2);
  // Another tool's call is no reply.
  const other = followReply(() => assert.fail('not a reply'));
  other.take('find', '{"action":{"action":"click","id":1}}');
});

import { buildModelRequest, normalizeModelConfig, requestModel } from '../jester-extension/src/background/model-client.js';
import { DESKTOP_SCHEMA } from '../desktop/src/main/agent/prompt.js';

test('a reply tool streamed is sent as it’s written (eager_input_streaming), and onCall hears its input grow', async () => {
  const config = normalizeModelConfig({ provider: 'anthropic', model: 'claude-sonnet-5-5', key: 'k' });
  const streamed = JSON.parse(buildModelRequest(config, { system: 's', prompt: 'p', schema: DESKTOP_SCHEMA, asCall: true, stream: true }).init.body);
  assert.equal(streamed.tools[0].name, 'reply');
  assert.equal(streamed.tools[0].eager_input_streaming, true);
  const whole = JSON.parse(buildModelRequest(config, { system: 's', prompt: 'p', schema: DESKTOP_SCHEMA, asCall: true }).init.body);
  assert.equal('eager_input_streaming' in whole.tools[0], false, 'not when the reply is waited for whole');

  // Claude's events, as the API sends them.
  const pieces = ['{"task":"Typing","action":', '{"action":"type","id":5,', '"text":"hi"}', ',"memory":{}}'];
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'reply', input: {} } },
    ...pieces.map((partial_json) => ({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
    { type: 'message_stop' }
  ];
  const sse = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  const fetchImpl = async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const heard = [];
  const follow = followReply((action) => heard.push({ action, after: seen.length }));
  const seen = [];
  const reply = await requestModel({ config, system: 's', prompt: 'p', schema: DESKTOP_SCHEMA, asCall: true, fetchImpl, onCall: (name, sofar) => (seen.push(sofar), follow.take(name, sofar)) });
  assert.equal(seen.length, 4);
  assert.deepEqual(heard, [{ action: { action: 'type', id: 5, text: 'hi' }, after: 3 }], 'whole at the third piece, before the reply had ended');
  assert.deepEqual(reply.json.action, { action: 'type', id: 5, text: 'hi' });
});

// The user takes over by moving the mouse (host.js handsOff): Skydive "will always prioritize user inputs over agent
// inputs, so you can take control at any time by moving your mouse".

import { TOOK_OVER } from '../desktop/src/main/agent/host.js';
import { runDesktopAgent } from '../desktop/src/main/agent/loop.js';

const SHOP = {
  snapshot: 50,
  app: { name: 'Browser', pid: 90 },
  window: { title: 'Shop', frame: { x: 0, y: 0, w: 900, h: 700 }, id: 4242 },
  elements: [
    { id: 1, role: 'link', label: 'Deals', depth: 3, frame: { x: 100, y: 100, w: 80, h: 20 } },
    { id: 2, role: 'link', label: 'Gifts', depth: 3, frame: { x: 100, y: 140, w: 80, h: 20 } }
  ]
};
/** A browser in front whose links take no accessibility press: each is clicked with the real pointer, at its middle. */
function frontPointer(cursor) {
  return fakeDriver({
    frontmost: { app: { pid: 90 } },
    act: (params) => (params.action === 'point' ? { x: 140, y: params.element === 1 ? 110 : 150, checked: true } : Promise.reject(new Error('none of the accessibility ways of clicking it worked'))),
    cursor: () => cursor(),
    snapshot: SHOP,
    glance: { allowed: false }
  });
}

test('a pointer this task moved, moved by the user, ends the task there: nothing more is done', async () => {
  let at = { x: 140, y: 110 };
  const { calls, driver } = frontPointer(() => at);
  const { host } = clocked(driver, { behind: () => false });
  host.begin();
  const first = await host.execute({ action: 'click', id: 1 }, SHOP);
  assert.equal(first.ok, true);
  assert.deepEqual(calls.filter(([cmd]) => cmd === 'click').map(([, params]) => [params.x, params.y]), [[140, 110]]);
  // Still where it left it (a pixel's rounding aside): the next goes ahead.
  at = { x: 141, y: 110 };
  assert.equal((await host.execute({ action: 'click', id: 2 }, SHOP)).ok, true);
  // The user has the mouse: nothing is clicked, and it's said why.
  at = { x: 600, y: 420 };
  const clicks = calls.filter(([cmd]) => cmd === 'click').length;
  const third = await host.execute({ action: 'click', id: 1 }, SHOP);
  assert.deepEqual(third, { ok: false, takeover: true, detail: TOOK_OVER });
  assert.equal(calls.filter(([cmd]) => cmd === 'click').length, clicks, 'no click after they took it');
  // A new task holds nothing of the last one's: it hasn't moved the pointer, so it never asks where it is.
  host.begin();
  const asked = calls.filter(([cmd]) => cmd === 'cursor').length;
  await host.execute({ action: 'scroll', direction: 'down' }, SHOP).catch(() => undefined);
  assert.equal(calls.filter(([cmd]) => cmd === 'cursor').length, asked);
});

test('a task that never moved the pointer never stops for it: the user works on while it presses and types behind', async () => {
  const { calls, driver } = fakeDriver({ frontmost: { app: { pid: 90 } }, act: () => ({ via: 'press' }), snapshot: SHOP, cursor: { x: 999, y: 999 } });
  const { host } = clocked(driver);
  host.begin();
  assert.equal((await host.execute({ action: 'click', id: 1 }, SHOP)).ok, true);
  assert.equal((await host.execute({ action: 'click', id: 2 }, SHOP)).ok, true);
  assert.equal(calls.some(([cmd]) => cmd === 'cursor'), false);
});

test('the task says the user took over, and stops, when the model’s next step meets their hand', async () => {
  let at = { x: 140, y: 110 };
  const { driver } = frontPointer(() => at);
  const { host } = clocked(driver, { behind: () => false });
  const replies = [{ action: { action: 'click', id: 1 } }, { action: { action: 'click', id: 2 } }, { action: { action: 'finish', say: 'Done.', success: true } }];
  const model = async () => {
    // The user grabs the mouse while the model thinks about the second click.
    if (replies.length === 2) at = { x: 700, y: 30 };
    return { json: replies.shift() };
  };
  const result = await runDesktopAgent({ goal: 'open Deals then Gifts', host, model, confirm: async () => true, platform: 'darwin' });
  assert.equal(result.ok, false);
  assert.equal(result.say, TOOK_OVER);
  assert.equal(result.takeover, true);
  assert.equal(result.actions, 1, 'the second click was never made');
});

import { replaySteps } from '../desktop/src/main/agent/replay.js';

test('a learned way the user takes over from ends there, said as theirs, and isn’t a failure for the model to take up', async () => {
  let at = { x: 140, y: 110 };
  const { driver } = frontPointer(() => at);
  const { host } = clocked(driver, { behind: () => false });
  const steps = [
    { action: { action: 'click' }, app: 'Browser', target: { role: 'link', label: 'Deals' } },
    { action: { action: 'click' }, app: 'Browser', target: { role: 'link', label: 'Gifts' } }
  ];
  let acted = 0;
  const result = await replaySteps({
    steps,
    goal: 'open Deals then Gifts',
    host,
    platform: 'darwin',
    onStep: (step) => {
      if (step.phase === 'acting' && (acted += 1) === 2) at = { x: 700, y: 30 };
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.takeover, true);
  assert.equal(result.detail, TOOK_OVER);
  assert.equal(result.step, 1);
});
