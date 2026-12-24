import test from 'node:test';
import assert from 'node:assert/strict';
import { runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { FIND_WAIT_MS, findNamed, namedTarget } from '../desktop/src/main/agent/find-named.js';
import { createDesktopHost } from '../desktop/src/main/agent/host.js';
import { PLAN_SCHEMA, plannerPrompt, validatePlan } from '../desktop/src/main/agent/plan.js';
import { createReadAhead, READ_AHEAD } from '../desktop/src/main/agent/read-ahead.js';
import { createStepClock } from '../desktop/src/main/agent/step-clock.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';

const frame = (x, y, w = 80, h = 30) => ({ x, y, w, h });
const screen = (elements, extra = {}) => ({ snapshot: 1, app: { name: 'Mail', pid: 7 }, window: { title: 'Inbox' }, elements, ...extra });

test('a named control is found by its kind and name, and only when one fits', () => {
  const mail = screen([
    { id: 0, role: 'searchfield', label: 'Search', frame: frame(600, 10) },
    { id: 1, role: 'button', label: 'Save', frame: frame(10, 10) },
    { id: 2, role: 'button', label: 'Save As…', frame: frame(100, 10) },
    { id: 3, role: 'button', label: 'New Message', frame: frame(200, 10) },
    { id: 4, role: 'text', label: 'New Message', frame: frame(200, 80) },
    { id: 5, role: 'button', label: 'Delete', disabled: true, frame: frame(300, 10) },
    { id: 6, role: 'textfield', label: 'First name', frame: frame(10, 200) },
    { id: 7, role: 'textfield', label: 'Last name', frame: frame(10, 240) }
  ]);
  const id = (text, options) => findNamed(mail, text, options).element?.id;
  assert.equal(id('Save button'), 1, 'the name exactly beats a longer one with it in');
  assert.equal(id('the Search field'), 0);
  assert.equal(id('New Message'), 3, 'words on the page are no control');
  assert.equal(id('Delete'), undefined, 'a greyed-out control is never pressed');
  assert.equal(id('First name field'), 6, 'an ordinal word that is part of the name is the name');
  assert.equal(id('Last name'), 7);
  assert.equal(id('the second field', {}), 7, 'counted down the screen');
  assert.equal(id('last field'), 7);
  assert.equal(id('field', { nth: 1 }), 6);
  assert.deepEqual(findNamed(mail, 'name field'), { partial: 2 }, 'names with it in: no guess');
  assert.deepEqual(findNamed(mail, 'Archive button'), { none: true });
  assert.equal(findNamed(mail, 'Search link').element, undefined, 'the kind said must be its kind');
});

test('two controls alike are told apart only by an ordinal, in reading order', () => {
  const doc = screen([
    { id: 0, role: 'button', label: 'Save', frame: frame(400, 300) },
    { id: 1, role: 'button', label: 'Save', frame: frame(10, 300) },
    { id: 2, role: 'button', label: 'Save', frame: frame(10, 20) },
    { id: 3, role: 'link', label: 'Save', frame: frame(10, 500) }
  ]);
  assert.deepEqual(findNamed(doc, 'Save button'), { ambiguous: 3 });
  assert.equal(findNamed(doc, 'the second Save button').element.id, 1, 'top line first, then left to right');
  assert.equal(findNamed(doc, 'Save button', { nth: 3 }).element.id, 0);
  assert.equal(findNamed(doc, 'last Save button').element.id, 0);
  assert.equal(findNamed(doc, 'second Save').element.id, 1, 'of the kind most of them are');
  assert.deepEqual(findNamed(doc, 'fifth Save button'), { none: true, fewer: 3 });
  // Spotify's field has no word of "search" in its name: its kind says it.
  assert.equal(findNamed(screen([{ id: 9, role: 'searchfield', label: 'What do you want to play?' }]), 'Search field').element.id, 9);
  assert.deepEqual(namedTarget('the 2nd "Reply" button'), { name: ['reply'], words: ['reply'], roles: new Set(['button', 'popup']), nth: 2 });
  assert.deepEqual(namedTarget('Button Shapes').name, ['button', 'shape'], 'a kind’s word mid-name is the name');
});

test('a name that only holds the words, or matches as a plural, is near it, never the one named', () => {
  const one = (role, label) => screen([{ id: 1, role, label, frame: frame(10, 10) }]);
  // Review 2026-12-17: each of these was clicked from the first read, with no model.
  assert.deepEqual(findNamed(one('button', 'Reply All'), 'Reply button'), { partial: 1 }, 'a reply to everyone');
  assert.deepEqual(findNamed(one('button', 'News'), 'New button'), { none: true }, 'News is never New');
  assert.deepEqual(findNamed(one('button', 'Play Next'), 'Play button'), { partial: 1 });
  assert.deepEqual(findNamed(one('button', 'Close Tab'), 'Close button'), { partial: 1 });
  assert.deepEqual(findNamed(one('row', 'Save the date for Friday'), 'Save'), { partial: 1 });
  assert.deepEqual(findNamed(one('button', 'Comments'), 'Comment button'), { partial: 1 }, 'a plural is near, not it');
  // The name exactly is still found among names near it, and what its kind says still settles it.
  const both = screen([
    { id: 1, role: 'button', label: 'Reply All', frame: frame(10, 10) },
    { id: 2, role: 'button', label: 'Reply', frame: frame(100, 10) }
  ]);
  assert.equal(findNamed(both, 'Reply button').element.id, 2);
  assert.equal(findNamed(one('searchfield', 'Search Mail'), 'Search field').element.id, 1, 'a search field is a search field');
  assert.equal(findNamed(one('textarea', 'Message'), 'Message text box').element.id, 1);
  assert.deepEqual(findNamed(one('textarea', 'Message body'), 'Message text box'), { partial: 1 });
});

test('an ordinal is the name only when a control is named that exactly; else it counts', () => {
  const list = (role, labels) => screen(labels.map((label, i) => ({ id: i, role, label, frame: frame(10, 10 + i * 30) })));
  assert.equal(findNamed(list('row', ['Alpha', 'Last Christmas', 'Zulu']), 'last row').element.label, 'Zulu', 'never the song with Last in it');
  assert.equal(findNamed(list('textfield', ['Name', 'Email', 'Second phone']), 'second text field').element.label, 'Email');
  assert.equal(findNamed(list('link', ['Home', 'Pricing', 'First steps guide']), 'first link').element.label, 'Home');
  assert.equal(findNamed(list('textfield', ['First name', 'Last name']), 'Last name field').element.label, 'Last name', 'exactly: the name');
});

test('a plan may name a control to click; the prompt keeps its size', () => {
  const plan = validatePlan({ task: 'Mail', say: 'Done.', steps: [{ label: 'New message', action: 'click', target: 'New Message button' }, { label: 'Second Save', action: 'click', target: 'Save button', nth: 2 }] });
  assert.deepEqual(plan.paths[0].steps[1], { label: 'Second Save', action: 'click', target: 'Save button', nth: 2 });
  assert.throws(() => validatePlan({ task: '', say: 'x', steps: [{ label: 'x', action: 'click', target: 'Save', nth: 0 }] }), /nth/);
  assert.throws(() => validatePlan({ task: '', say: 'x', steps: [{ label: 'x', action: 'click', target: 'Save', id: 3 }] }), /Unexpected step field/);
  assert.throws(() => validatePlan({ task: '', say: 'x', steps: [{ label: 'x', action: 'click' }] }), /target/);
  assert.ok(PLAN_SCHEMA.properties.paths.items.properties.steps.items.anyOf.some((part) => part.properties.action.enum[0] === 'click'));
  // As long as three ways, made from the screen, take to ask for (desktop-planner's token test).
  assert.ok(plannerPrompt('win32').length < 5200, `${plannerPrompt('win32').length}`);
  assert.match(plannerPrompt('darwin'), /^click: target/m);
});

/**
 * Mail behind the real host, as jester-driver shows it: `appears` looks go by before its New Message button is drawn,
 * the clock moving as a real one would (each look 40 ms, each wait its own length). Acting on a read that isn't the
 * newest is refused, as the driver does.
 */
function fakeMail({ appears = 0, saves = 1, title = 'Inbox' } = {}) {
  const calls = [];
  const state = { read: 0, looks: 0, clock: 0, pressed: [], title };
  const snapshot = () => {
    state.read += 1;
    state.looks += 1;
    state.clock += 40;
    const shown = state.looks > appears;
    return {
      snapshot: state.read,
      app: { name: 'Mail', pid: 7 },
      window: { title: state.title, frame: frame(0, 0, 900, 700) },
      elements: [
        { id: 0, role: 'button', label: 'Get Mail', frame: frame(10, 10) },
        ...Array.from({ length: saves }, (_, i) => ({ id: 1 + i, role: 'button', label: 'Send', frame: frame(100 + i * 90, 10) })),
        ...(shown ? [{ id: 10, role: 'button', label: 'New Message', frame: frame(400, 10) }] : []),
        ...(state.pressed.includes(10) ? [{ id: 11, role: 'textfield', label: 'To', focused: true, frame: frame(10, 80) }] : [])
      ]
    };
  };
  const driver = {
    call: async (cmd, params = {}) => {
      calls.push([cmd, params]);
      switch (cmd) {
        case 'snapshot':
          return snapshot();
        case 'frontmost':
          return { app: { pid: 7, name: 'Mail' }, window: state.frontWindow || { title: state.title } };
        case 'act':
          if (params.snapshot !== state.read) throw new Error('the screen has been read again since; use the newest numbers');
          if (params.action === 'press') state.pressed.push(params.element);
          return { element: {} };
        default:
          return {};
      }
    }
  };
  const host = createDesktopHost({
    driver,
    activate: async () => undefined,
    openApp: async () => ({ ok: true, text: 'Switched to Mail' }),
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true }),
    wait: async (ms) => {
      state.clock += ms;
    },
    now: () => state.clock,
    platform: 'darwin'
  });
  return { calls, state, host, now: () => state.clock };
}

const planOf = (...steps) => ({ task: 'New message', say: 'A new message is open.', steps });

/** A model that answers from a script, and fails the test if asked for more. */
function scripted(...replies) {
  const requests = [];
  const model = async (request) => {
    requests.push(request);
    if (!replies.length) assert.fail(`a model call nobody planned for: ${request.prompt.slice(0, 200)}`);
    return { json: replies.shift() };
  };
  return { model, requests };
}

const noAsking = async () => assert.fail('nothing here needs asking');

test('a planned click on a named control takes no model call beyond the plan', async () => {
  const mail = fakeMail();
  const { model, requests } = scripted(planOf({ label: 'New message', action: 'click', target: 'New Message button' }));
  const steps = [];
  const result = await runPlannedAgent({ goal: 'Start a new email in Mail', host: mail.host, model, confirm: noAsking, platform: 'darwin', now: mail.now, onStep: (step) => steps.push(step) });
  assert.equal(result.ok, true, result.say);
  assert.equal(requests.length, 1, 'the planner only');
  assert.deepEqual(mail.state.pressed, [10]);
  // Learned as any click is: by the control's kind and name, for a replay's exact match (screen.js findTarget).
  assert.deepEqual(result.trace.map(({ action, target }) => [action, target]), [[{ action: 'click' }, { role: 'button', label: 'New Message' }]]);
  assert.equal(steps.some((step) => step.phase === 'named'), false, 'found on the first read: nothing waited for');
});

test('a named control not drawn yet is waited for, by looks, not a sleep', async () => {
  const mail = fakeMail({ appears: 3 });
  const { model, requests } = scripted(planOf({ label: 'New message', action: 'click', target: 'New Message button' }));
  const steps = [];
  const result = await runPlannedAgent({ goal: 'Start a new email in Mail', host: mail.host, model, confirm: noAsking, platform: 'darwin', now: mail.now, onStep: (step) => steps.push(step) });
  assert.equal(result.ok, true, result.say);
  assert.equal(requests.length, 1);
  assert.deepEqual(mail.state.pressed, [10]);
  const named = steps.find((step) => step.phase === 'named');
  assert.equal(named.found, true);
  // Three looks after the first read, 200 ms apart and 40 ms each: found at 720 ms, well inside 1.5 s.
  assert.equal(named.waited, 720);
  assert.ok(named.waited < FIND_WAIT_MS);
});

test('a named control that never comes, or two alike, goes to the model as before', async () => {
  // Then another way is asked for (executor.js recover); here there's none.
  const none = { task: '', say: '', outcomes: [], doneWhen: [], paths: [], blocked: 'There’s no way to' };
  const never = fakeMail({ appears: 1000 });
  const eyes = { action: { action: 'finish', success: false, say: 'There is no New Message button.' } };
  const missing = scripted(planOf({ label: 'New message', action: 'click', target: 'New Message button' }), eyes, none);
  const steps = [];
  const gone = await runPlannedAgent({ goal: 'Start a new email in Mail', host: never.host, model: missing.model, confirm: noAsking, platform: 'darwin', now: never.now, onStep: (step) => steps.push(step) });
  assert.equal(gone.ok, false);
  assert.equal(missing.requests.length, 3, 'the plan, the model’s eyes, then another way');
  assert.equal(JSON.parse(missing.requests[1].prompt).doing.what, 'Click New Message button');
  const named = steps.find((step) => step.phase === 'named');
  assert.equal(named.found, false);
  assert.ok(named.waited >= FIND_WAIT_MS && named.waited < FIND_WAIT_MS + 300, `${named.waited} ms`);
  assert.deepEqual(never.state.pressed, []);

  const two = fakeMail({ saves: 2 });
  const alike = scripted(planOf({ label: 'Send', action: 'click', target: 'Send button' }), { action: { action: 'finish', success: false, say: 'Two Send buttons.' } }, none);
  const looked = [];
  await runPlannedAgent({ goal: 'send my draft in Mail', host: two.host, model: alike.model, confirm: noAsking, platform: 'darwin', now: two.now, onStep: (step) => looked.push(step) });
  assert.equal(alike.requests.length, 3);
  assert.deepEqual(two.state.pressed, [], 'no guess between two');
  assert.equal(looked.find((step) => step.phase === 'named').why, '2 alike');
  assert.equal(two.state.looks, 2, 'two alike aren’t waited out: one look, and one for another way');

  // Only a name near it on screen: the model's at once, never clicked, and not waited out either.
  const near = fakeMail();
  const nearly = scripted(planOf({ label: 'Get', action: 'click', target: 'Get button' }), { action: { action: 'finish', success: false, say: 'No Get button.' } }, none);
  const told = [];
  await runPlannedAgent({ goal: 'get my mail', host: near.host, model: nearly.model, confirm: noAsking, platform: 'darwin', now: near.now, onStep: (step) => told.push(step) });
  assert.equal(nearly.requests.length, 3);
  assert.deepEqual(near.state.pressed, [], 'Get Mail isn’t Get');
  assert.equal(told.find((step) => step.phase === 'named').why, 'only names near it');
  assert.equal(near.state.looks, 2);
});

test('a control waited for is never matched in another app that came in front meanwhile', async () => {
  // Pages has no Continue button yet; two looks into the wait, another app's window with one comes forward.
  const state = { read: 0, clock: 0, other: false, armedAt: null, pressed: [] };
  const snapshot = () => {
    state.read += 1;
    state.clock += 40;
    if (state.armedAt !== null && state.read >= state.armedAt + 2) state.other = true;
    return state.other
      ? { snapshot: state.read, app: { name: 'Software Update', pid: 9 }, window: { title: 'Update', frame: frame(0, 0, 400, 300) }, elements: [{ id: 0, role: 'button', label: 'Continue', frame: frame(10, 10) }] }
      : { snapshot: state.read, app: { name: 'Pages', pid: 7 }, window: { title: 'Pages', frame: frame(0, 0, 900, 700) }, elements: [{ id: 0, role: 'button', label: 'Get Started', frame: frame(10, 10) }] };
  };
  const driver = {
    call: async (cmd, params = {}) => {
      if (cmd === 'snapshot') return snapshot();
      if (cmd === 'frontmost') return state.other ? { app: { pid: 9, name: 'Software Update' }, window: { title: 'Update' } } : { app: { pid: 7, name: 'Pages' }, window: { title: 'Pages' } };
      if (cmd === 'act') {
        if (params.snapshot !== state.read) throw new Error('the screen has been read again since; use the newest numbers');
        state.pressed.push([state.other ? 'Software Update' : 'Pages', params.element]);
        return { element: {} };
      }
      return {};
    }
  };
  const host = createDesktopHost({ driver, activate: async () => undefined, openApp: async () => ({ ok: true, text: 'Switched to Pages' }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async (ms) => void (state.clock += ms), now: () => state.clock, platform: 'darwin' });
  const { model, requests } = scripted(
    { task: 'Start', say: 'Started.', steps: [{ label: 'Open Pages', action: 'open_app', name: 'Pages' }, { label: 'Continue', action: 'click', target: 'Continue button' }] },
    { action: { action: 'finish', success: false, say: 'Pages isn’t in front.' } }
  );
  const steps = [];
  const onStep = (step) => {
    steps.push(step);
    if (step.phase === 'step' && step.index === 2) state.armedAt = state.read;
  };
  const result = await runPlannedAgent({ goal: 'Open Pages and press Continue', host, model, confirm: noAsking, platform: 'darwin', now: () => state.clock, onStep });
  assert.equal(result.ok, false);
  assert.deepEqual(state.pressed, [], 'nothing pressed in Software Update');
  const named = steps.find((step) => step.phase === 'named');
  assert.equal(named.found, false);
  assert.equal(named.why, 'another app in front');
  assert.ok(named.waited < FIND_WAIT_MS, `${named.waited} ms: not waited out`);
  // The model takes the step over told why, as when the app was away before the wait.
  assert.match(JSON.parse(requests[1].prompt).told?.detail || requests[1].prompt, /Pages isn’t in front/);
});

test('a planned click is asked about as any click is: a plan approves nothing', async () => {
  const mail = fakeMail();
  const { model } = scripted(planOf({ label: 'Send it', action: 'click', target: 'Send button' }));
  const asked = [];
  const declined = await runPlannedAgent({ goal: 'tidy up my inbox', host: mail.host, model, confirm: async ({ label }) => (asked.push(label), false), platform: 'darwin', now: mail.now });
  assert.equal(asked.length, 1, asked.join());
  assert.match(asked[0], /Send/);
  assert.deepEqual(mail.state.pressed, [], 'not sent');
  assert.equal(declined.ok, false);
});

test('the first read got ready ahead is used when it is the screen now, and thrown away when not', async () => {
  let clock = 0;
  let front = true;
  let latest = 1;
  const reads = [];
  const ahead = createReadAhead({
    observe: async () => {
      reads.push(clock);
      clock += 300;
      return { ok: true, snapshot: { snapshot: latest, app: { pid: 7 }, window: { title: 'Inbox' } } };
    },
    inFront: async () => ((clock += 5), front),
    newest: () => latest,
    now: () => clock
  });
  assert.equal(await ahead.take(), null, 'none got ready');
  assert.equal(ahead.start(), true);
  await new Promise((resolve) => setImmediate(resolve));
  clock += 100;
  const hit = await ahead.take();
  assert.equal(hit.saved, 295, 'its 300 ms read, less the 5 ms check');
  assert.equal(await ahead.take(), null, 'used once');

  assert.equal(ahead.start(), false, 'not forced: once every few seconds');
  assert.equal(ahead.start({ force: true }), true);
  clock += READ_AHEAD.lifeMs + 1;
  assert.deepEqual(await ahead.take(), { miss: 'too old' });

  ahead.start({ force: true });
  await new Promise((resolve) => setImmediate(resolve));
  latest = 9;
  assert.deepEqual(await ahead.take(), { miss: 'read again since' });
  latest = 1;
  ahead.start({ force: true });
  front = false;
  assert.deepEqual(await ahead.take(), { miss: 'another window in front' });
  front = true;

  // Still being read when asked for: waited for, and only the rest of its time counts as saved.
  ahead.start({ force: true });
  const taken = ahead.take();
  const done = await taken;
  assert.equal(done.saved, 0, 'asked for the moment it began: nothing saved, nothing lost');
});

test('the host gets the first read ready, and a task takes it with no read of its own', async () => {
  const mail = fakeMail();
  assert.equal(mail.host.readAhead({ force: true }), true);
  await new Promise((resolve) => setImmediate(resolve));
  const reads = () => mail.calls.filter(([cmd]) => cmd === 'snapshot').length;
  assert.equal(reads(), 1);
  const clock = createStepClock(mail.now);
  const { model } = scripted(planOf({ label: 'New message', action: 'click', target: 'New Message button' }));
  const steps = [];
  const result = await runPlannedAgent({ goal: 'Start a new email in Mail', host: mail.host, model, confirm: noAsking, platform: 'darwin', now: mail.now, onStep: (step) => (steps.push(step), clock.mark(step)) });
  assert.equal(result.ok, true, result.say);
  const ready = steps.find((step) => step.phase === 'ready');
  assert.equal(ready.hit, true);
  // The ready read took the fake's 40 ms; the check that it's still in front took none.
  assert.equal(ready.saved, 40);
  assert.match(clock.summary(), /read ahead, 40 ms saved/);
  assert.deepEqual(clock.totals().ahead, { tried: 1, hits: 1, saved: 40 });

  // Another window came forward since: thrown away, and the screen read as always.
  const moved = fakeMail();
  moved.host.readAhead({ force: true });
  await new Promise((resolve) => setImmediate(resolve));
  moved.state.title = 'Drafts';
  const again = scripted(planOf({ label: 'New message', action: 'click', target: 'New Message button' }));
  const seen = [];
  await runPlannedAgent({ goal: 'Start a new email in Mail', host: moved.host, model: again.model, confirm: noAsking, platform: 'darwin', now: moved.now, onStep: (step) => seen.push(step) });
  assert.deepEqual(seen.find((step) => step.phase === 'ready'), { phase: 'ready', hit: false, why: 'another window in front', read: 40 });
});

test('with no window title from the window server (no Screen Recording), the read ahead is told by its place', async () => {
  const outcome = async (frontWindow) => {
    const mail = fakeMail();
    mail.state.frontWindow = frontWindow;
    mail.host.readAhead({ force: true });
    await new Promise((resolve) => setImmediate(resolve));
    const got = await mail.host.ahead();
    return got?.seen ? 'used' : got?.miss;
  };
  // mac.rs frontmost: the title is kCGWindowName, null without Screen Recording; its bounds need no permission.
  assert.equal(await outcome({ title: null, bounds: frame(0, 0, 900, 700) }), 'used');
  assert.equal(await outcome({ title: null, bounds: frame(1, 0, 900, 701) }), 'used', 'a point either way is the same place');
  assert.equal(await outcome({ title: null, bounds: frame(200, 100, 600, 400) }), 'another window in front', 'another of its windows');
  assert.equal(await outcome({ title: null }), 'used', 'nothing to tell them by: the same app');
  assert.equal(await outcome({ title: 'Drafts', bounds: frame(0, 0, 900, 700) }), 'another window in front', 'a title, when there is one, decides');
});

test('voice commands for the assistant get its first read ready; prepare does when told the words look like it', async () => {
  const readAheads = [];
  const order = [];
  let running = false;
  const runner = createVoiceRunner({
    driver: { call: async (cmd) => (cmd === 'apps' ? { apps: [] } : cmd === 'frontmost' ? { app: { name: 'Mail' } } : {}) },
    dispatch: async () => ({ ok: true, label: '', detail: '' }),
    canPost: () => true,
    onJester: () => undefined,
    run: async () => '',
    installed: () => [],
    platform: 'darwin',
    wait: async () => undefined,
    assistant: {
      ready: async () => true,
      get running() {
        return running;
      },
      cancel() {},
      readAhead: (options) => (readAheads.push(options), order.push('read ahead')),
      run: async () => (order.push('task'), { ok: true, text: 'Done.' })
    }
  });
  await runner.run('archive the newest email from Sam');
  assert.deepEqual(order, ['read ahead', 'task'], 'begun before the task asks for it');
  assert.deepEqual(readAheads, [{ force: true }]);
  runner.prepare();
  assert.equal(readAheads.length, 1, 'only the apps, unless the words look like work on the screen');
  runner.prepare({ screen: true });
  assert.deepEqual(readAheads.at(-1), {});
  running = true;
  runner.prepare({ screen: true });
  assert.equal(readAheads.length, 2, 'never over a task at work');
});
