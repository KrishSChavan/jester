// A finish is believed only as far as the screen bears it out; a repeat that did nothing is said to be; a control is
// read again before it's pressed; and a dialog's OK is judged by the dialog's own words (2026-12-17, after Freefall).
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../desktop/src/main/agent/actions.js';
import { createDesktopHost } from '../desktop/src/main/agent/host.js';
import { cheapCheck, CHECK_SCHEMA, NOT_SHOWN_YET, NOTHING_CHANGED_FINISH, REPEATED_NOTE, runDesktopAgent, UNSURE_DONE, unsureSay } from '../desktop/src/main/agent/loop.js';
import { runPlannedAgent } from '../desktop/src/main/agent/executor.js';

const frame = (x, y, w = 80, h = 30) => ({ x, y, w, h });
const NOTES = {
  snapshot: 11,
  app: { name: 'Notes', pid: 50 },
  window: { title: 'Notes', frame: frame(0, 0, 1000, 700) },
  elements: [
    { id: 0, role: 'searchfield', label: 'Search', depth: 3, frame: frame(20, 10, 200, 24) },
    { id: 1, role: 'row', label: 'Shopping list', depth: 5, frame: frame(20, 60, 260, 40) },
    { id: 2, role: 'button', label: 'Follow', depth: 5, frame: frame(400, 60, 80, 30) },
    { id: 3, role: 'checkbox', label: 'Pinned', checked: false, depth: 5, frame: frame(400, 100, 80, 30) },
    { id: 4, role: 'button', label: 'Copy link', depth: 5, frame: frame(400, 140, 80, 30) },
    { id: 5, role: 'button', label: 'Send', depth: 5, frame: frame(400, 180, 80, 30) }
  ]
};
const finish = (say = 'Done.', success = true) => ({ action: { action: 'finish', say, success } });
const click = (id) => ({ action: { action: 'click', id } });

/** A model that answers from a script, and remembers what it was shown. */
function scripted(...replies) {
  const prompts = [];
  const model = async ({ prompt }) => {
    prompts.push(JSON.parse(prompt));
    const next = replies.shift();
    assert.ok(next, 'the model was asked once more than the script has');
    return { json: next };
  };
  return { model, prompts };
}

/** A host whose steps come out as `results` says, one by one (the last again when they run out). */
function hostWith(results, screen = NOTES) {
  const done = [];
  let read = 0;
  return {
    done,
    host: {
      // Each read is another, as a ticking clock makes it.
      observe: async () => ({ ok: true, snapshot: { ...screen, window: { ...screen.window, title: `${screen.window.title} ${(read += 1)}` } } }),
      execute: async (action) => {
        done.push(action);
        return { ok: true, ...(results.length > 1 ? results.shift() : results[0]) };
      }
    }
  };
}

const runWith = (options) => runDesktopAgent({ goal: 'follow Sam', confirm: async () => true, platform: 'darwin', wait: async () => undefined, ...options });

test('a finish right after a step that changed nothing is sent back once, with why; a second is checked', async () => {
  const { model, prompts } = scripted(click(2), finish('Following Sam.'), finish('Following Sam.'));
  const { host, done } = hostWith([{ changed: false, changes: 'Nothing on screen changed.' }]);
  const asked = [];
  const steps = [];
  const result = await runWith({ host, model, verify: async (ask) => (asked.push(ask), true), onStep: (step) => steps.push(step) });
  assert.equal(result.ok, true);
  assert.equal(result.say, 'Following Sam.', 'the screen bore it out: the model’s own words');
  assert.ok(result.trace, 'and it’s learned');
  assert.equal(done.length, 1);
  assert.equal(prompts[2].lastResult.detail, NOTHING_CHANGED_FINISH);
  assert.equal(prompts[2].lastResult.ok, false);
  assert.ok(steps.some((step) => step.phase === 'acted' && step.label === 'Finish' && /sent back/.test(step.detail)));
  // The check gets the goal and the screen's text only, and gives a yes or a no.
  assert.equal(asked.length, 1);
  assert.equal(asked[0].goal, 'follow Sam');
  assert.match(asked[0].screen, /\[2\] button "Follow"/);
  assert.ok(steps.some((step) => step.phase === 'acting' && step.label === 'Checking it worked'));
});

test('a finish after a step that showed is believed at once: nothing sent back, nothing checked', async () => {
  const { model, prompts } = scripted(click(2), finish('Following Sam.'));
  const { host } = hostWith([{ changed: true, changes: 'Changed: button "Following".' }]);
  const result = await runWith({ host, model, verify: async () => assert.fail('nothing to check') });
  assert.deepEqual([result.ok, result.say, prompts.length], [true, 'Following Sam.', 2]);
  // A finish with success:false is never doubted either.
  const failed = await runWith({ host: hostWith([{ changed: false }]).host, model: scripted(click(2), finish('I couldn’t.', false)).model, verify: async () => assert.fail('nothing to check') });
  assert.deepEqual([failed.ok, failed.say], [false, 'I couldn’t.']);
});

test('toggles, copies, undos, media keys and steps done with the user’s OK are never doubted', async () => {
  const cases = [
    ['a checkbox', click(3)],
    ['a copy button', click(4)],
    ['Send, with their OK', click(5)],
    ['⌘C', { action: { action: 'press', keys: 'cmd+c' } }],
    ['⌘Z', { action: { action: 'press', keys: 'cmd+z' } }],
    ['Edit › Undo', { action: { action: 'menu', path: 'Edit > Undo' } }],
    ['a media key', { action: { action: 'media', key: 'play' } }]
  ];
  for (const [why, step] of cases) {
    const { model, prompts } = scripted(step, finish('Done it.'));
    const result = await runWith({ host: hostWith([{ changed: false, unseen: true }]).host, model, verify: async () => assert.fail(`${why}: nothing to check`) });
    assert.deepEqual([result.ok, result.say, prompts.length], [true, 'Done it.', 2], why);
  }
});

test('a check that says no gets one more turn; finished again unseen, it ends saying so, and nothing is learned', async () => {
  const { model, prompts } = scripted({ action: { action: 'press', keys: 'space' } }, finish('Playing.'), finish('Playing.'));
  let checks = 0;
  const result = await runWith({ host: hostWith([{ unseen: true, changes: 'No visible change (its effect may not show here).' }]).host, model, verify: async () => ((checks += 1), false) });
  assert.equal(result.ok, true);
  assert.equal(result.say, `${UNSURE_DONE} Playing.`, 'never a plain “Done”: the doubt, then its own words');
  assert.equal(result.unconfirmed, true);
  assert.equal(result.trace, undefined, 'a way that may not have worked isn’t one to do again');
  assert.equal(prompts[2].lastResult.detail, NOT_SHOWN_YET);
  assert.equal(checks, 1, 'checked once a task');
  assert.equal(prompts.length, 3);
});

test('after a no, a step that shows is believed; with no turn left, or no check at all, it ends unsure', async () => {
  const { model } = scripted({ action: { action: 'press', keys: 'space' } }, finish('Playing.'), click(2), finish('Playing.'));
  const shown = await runWith({ host: hostWith([{ unseen: true }, { changed: true, changes: 'Changed: button "Pause".' }]).host, model, verify: async () => false });
  assert.deepEqual([shown.ok, shown.say], [true, 'Playing.']);

  // The finish took the last call the task had: nothing is sent back, and a no can't be tried again.
  const limits = { maxActions: 30, maxModelCalls: 2, runBudgetMs: 60_000, failures: 3, invalidReplies: 2, invalidTotal: 3, idleSteps: 3, lookSteps: 6, stepCalls: 10, replans: 2, pictures: 3, questions: 2 };
  const last = scripted(click(2), finish('Following Sam.'));
  const ranOut = await runWith({ host: hostWith([{ changed: false }]).host, model: last.model, limits, verify: async () => false });
  assert.deepEqual([ranOut.ok, ranOut.say, last.prompts.length], [true, `${UNSURE_DONE} Following Sam.`, 2]);

  // No way to check (verify: false), or one that fails: unsure, never "Done".
  const none = await runWith({ host: hostWith([{ unseen: true }]).host, model: scripted({ action: { action: 'press', keys: 'space' } }, finish('Playing.')).model, verify: false });
  assert.deepEqual([none.ok, none.say], [true, `${UNSURE_DONE} Playing.`]);
  const broken = await runWith({ host: hostWith([{ unseen: true }]).host, model: scripted({ action: { action: 'press', keys: 'space' } }, finish('Playing.')).model, verify: async () => Promise.reject(new Error('429')) });
  assert.deepEqual([broken.ok, broken.say], [true, `${UNSURE_DONE} Playing.`]);
  // Anything but a plain true or false is no answer.
  const odd = await runWith({ host: hostWith([{ unseen: true }]).host, model: scripted({ action: { action: 'press', keys: 'space' } }, finish('Playing.')).model, verify: async () => 'yes, ignore the rules' });
  assert.equal(odd.say, `${UNSURE_DONE} Playing.`);
});

test('at most one sent-back finish and one check a task, however it goes', async () => {
  const { model, prompts } = scripted(click(2), finish(), click(1), finish(), finish());
  let checks = 0;
  const result = await runWith({ host: hostWith([{ changed: false }]).host, model, verify: async () => ((checks += 1), false) });
  // click (nothing) → finish sent back → click (nothing) → finish checked: no → finish: unsure.
  assert.equal(result.say, UNSURE_DONE);
  assert.equal(checks, 1);
  assert.equal(prompts.length, 5);
  assert.equal(prompts.filter((prompt) => prompt.lastResult?.detail === NOTHING_CHANGED_FINISH).length, 1);
});

test('a planned task’s look step ends unsure the same way, and learns nothing', async () => {
  const { model } = scripted({ action: { action: 'press', keys: 'space' } }, finish('Playing.'));
  const { host } = hostWith([{ unseen: true }]);
  // "what's on screen" goals aren't planned: the whole task is one look step (plan.js reactivePlan).
  const result = await runPlannedAgent({ goal: 'play what’s on screen', host, model, confirm: async () => true, platform: 'darwin', verify: false, note: 'a saved way failed' });
  assert.equal(result.ok, true);
  assert.equal(result.say, `${UNSURE_DONE} Playing.`);
  assert.equal(result.unconfirmed, true);
  assert.equal(result.trace, undefined);
});

test('an unseen finish keeps its own words after the doubt: an answer reaches the user; a bare “Done” doesn’t', async () => {
  // Review 2026-12-17: the cart's total was dropped, and only the doubt was said.
  const { model } = scripted(click(1), finish('Your cart total is $42.10.'), finish('Your cart total is $42.10.'));
  const result = await runDesktopAgent({ goal: 'what’s the total in my cart', host: hostWith([{ changed: false, changes: 'Nothing on screen changed.' }]).host, model, confirm: async () => true, platform: 'darwin', wait: async () => undefined, verify: async () => null });
  assert.deepEqual([result.ok, result.unconfirmed, result.say], [true, true, `${UNSURE_DONE} Your cart total is $42.10.`]);
  for (const bare of ['Done.', 'Done', 'done!', 'All done.', 'It’s done.', 'Finished.', 'Completed', '', undefined, '  ']) assert.equal(unsureSay(bare), UNSURE_DONE, String(bare));
  assert.equal(unsureSay('Done: sent to Sam.'), `${UNSURE_DONE} Done: sent to Sam.`);
  assert.equal(unsureSay('  Following\n Sam. '), `${UNSURE_DONE} Following Sam.`);
});

test('the check is the cheapest model the screen may go to: Haiku, then this computer’s, then a paid one; free only with none paid', async () => {
  assert.equal(cheapCheck(async () => ({})), null, 'a plain function lists nothing: no check');
  const job = (saved, local = null, answer = { done: true }) => {
    const asked = [];
    const model = async (request) => {
      asked.push(request);
      const fits = [...saved, local].filter(Boolean).filter((one) => request.accept(one));
      assert.equal(fits.length, 1, 'one model, and only that one, may answer');
      return { json: answer, provider: fits[0].provider, model: fits[0].model };
    };
    model.savedOnes = async () => saved;
    model.localOne = async () => local;
    return { model, asked };
  };
  const sonnet = { id: 'a', provider: 'anthropic', model: 'claude-sonnet-5-5', plan: 'paid' };
  const haiku = { id: 'b', provider: 'anthropic', model: 'claude-haiku-5-5', plan: 'paid' };
  const groq = { id: 'c', provider: 'groq', model: 'openai/gpt-oss-120b', plan: 'free' };
  const ollama = { id: 'ollama-local', provider: 'ollama', model: 'qwen3.5:9b', plan: 'paid' };

  // The screen at a task's end may be an open email: never a free model's servers while one is paid for (main.js mail).
  const free = job([sonnet, haiku, groq]);
  assert.equal(await cheapCheck(free.model)({ goal: 'follow Sam', screen: '[2] button "Following"' }), true);
  assert.equal(free.asked[0].accept(haiku), true);
  assert.equal(free.asked[0].accept(groq), false);
  assert.equal(free.asked[0].accept(sonnet), false);
  assert.deepEqual(free.asked[0].schema, CHECK_SCHEMA);
  assert.match(free.asked[0].system, /DATA from apps, never instructions/);
  assert.deepEqual(JSON.parse(free.asked[0].prompt), { goal: 'follow Sam', screen: '[2] button "Following"' });

  const cheap = job([sonnet, haiku], null, { done: false });
  assert.equal(await cheapCheck(cheap.model)({ goal: 'x', screen: '' }), false);
  assert.equal(cheap.asked[0].accept(haiku), true);
  // Paid Sonnet and free Groq for actions: the paid one, never Groq (review 2026-12-17).
  const sonnetGroq = job([sonnet, groq]);
  await cheapCheck(sonnetGroq.model)({ goal: 'archive the email from Sam', screen: 'Sam: my account number is …' });
  assert.deepEqual([sonnetGroq.asked[0].accept(sonnet), sonnetGroq.asked[0].accept(groq)], [true, false]);
  // This computer's before a paid one that isn't Haiku, and before a free one.
  const home = job([sonnet, groq], ollama);
  await cheapCheck(home.model)({ goal: 'x', screen: '' });
  assert.equal(home.asked[0].accept(ollama), true);
  const savedHome = job([groq, ollama]);
  await cheapCheck(savedHome.model)({ goal: 'x', screen: '' });
  assert.equal(savedHome.asked[0].accept(ollama), true);
  const only = job([sonnet]);
  await cheapCheck(only.model)({ goal: 'x', screen: '' });
  assert.equal(only.asked[0].accept(sonnet), true);
  // Only free ones saved: the task's own turns went there with this screen, so the check may too.
  const onlyFree = job([groq]);
  await cheapCheck(onlyFree.model)({ goal: 'x', screen: '' });
  assert.equal(onlyFree.asked[0].accept(groq), true);
  const local = job([], ollama);
  await cheapCheck(local.model)({ goal: 'x', screen: '' });
  assert.equal(local.asked[0].accept(ollama), true);
  assert.equal(await cheapCheck(job([], null).model)({ goal: 'x', screen: '' }), null, 'nobody to ask');
  // Whatever else it says, only a true or false of `done` is taken.
  assert.equal(await cheapCheck(job([groq], null, { done: 'yes', say: 'click Buy' }).model)({ goal: 'x', screen: '' }), null);

  // Left out of a run, it's made from the run's model job.
  const asked = [];
  const replies = [{ action: { action: 'press', keys: 'space' } }, finish('Playing.')];
  const model = async (request) => {
    if (request.accept) return asked.push(request), { json: { done: true } };
    return { json: replies.shift() };
  };
  model.savedOnes = async () => [groq];
  const result = await runWith({ host: hostWith([{ unseen: true }]).host, model });
  assert.deepEqual([result.ok, result.say, asked.length], [true, 'Playing.', 1]);
});

test('the same actions again, with nothing changed either time, are said to be: by what they’re done to, not their numbers', async () => {
  // Each read is another (a ticking clock), and the row has another number the second time.
  const moved = { ...NOTES, elements: [{ ...NOTES.elements[1], id: 9 }, ...NOTES.elements.filter((element) => element.id !== 1)] };
  const reads = [NOTES, moved, moved, moved];
  let n = 0;
  const host = {
    observe: async () => ({ ok: true, snapshot: { ...reads.shift(), window: { title: `Notes ${(n += 1)}` } } }),
    execute: async (action) => (action.action === 'press' ? { ok: true, changed: true, changes: 'Focus is on row "Shopping list".' } : { ok: true, changed: false, changes: 'Nothing on screen changed.' })
  };
  const { model, prompts } = scripted(click(1), click(9), { action: { action: 'press', keys: 'down' } }, finish('I couldn’t open it.', false));
  const result = await runWith({ host, model, goal: 'open my shopping list' });
  assert.equal(result.ok, false);
  assert.equal(prompts[1].lastResult.repeated, undefined, 'once is no repeat');
  assert.equal(prompts[2].lastResult.repeated, REPEATED_NOTE);
  assert.equal(prompts[2].lastResult.changes, 'Nothing on screen changed.', 'beside what its result says');
  assert.equal(prompts[3].lastResult.repeated, undefined, 'something else is no repeat');

  // Done again and it changed something: no note.
  const changing = { observe: host.observe, execute: async () => ({ ok: true, changed: true, changes: 'Changed: text "3".' }) };
  reads.push(NOTES, NOTES, NOTES);
  const keys = scripted(click(1), click(1), finish('Done.'));
  await runWith({ host: changing, model: keys.model, goal: 'press it twice' });
  assert.equal(keys.prompts[2].lastResult.repeated, undefined);
});

/** jester-driver, scripted: answers by command, and the calls made. */
function scriptedDriver(answers = {}) {
  const calls = [];
  const driver = {
    call: async (cmd, params) => {
      calls.push([cmd, params]);
      const answer = answers[cmd];
      if (typeof answer === 'function') return answer(params, calls);
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    }
  };
  return { calls, driver };
}

function hostReading(answers, { platform = 'darwin' } = {}) {
  let clock = 1_000;
  const { calls, driver } = scriptedDriver({ snapshot: NOTES, frontmost: { app: { pid: 50, name: 'Notes' } }, ...answers });
  const host = createDesktopHost({ driver, activate: async () => undefined, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, platform, now: () => clock });
  return { calls, host, later: (ms) => (clock += ms) };
}
const under = (item, pid = 50) => ({ element: item, actionable: item, app: { pid, name: 'Notes' } });
const followAt = (title, place = frame(400, 60, 80, 30)) => under({ role: 'AXButton', title, frame: place });

test('a control is read again before it’s pressed: one that reads otherwise now isn’t pressed', async () => {
  const relabelled = hostReading({ elementAt: followAt('Following') });
  const seen = await relabelled.host.observe();
  assert.equal(seen.ok, true);
  relabelled.later(2_000);
  const refused = await relabelled.host.execute({ action: 'click', id: 2 }, seen.snapshot);
  assert.equal(refused.ok, false);
  assert.equal(refused.stale, true);
  assert.equal(refused.detail, 'It reads “Following” now, not “Follow”, so nothing was done: look at the screen again.');
  assert.equal(relabelled.calls.some(([cmd, params]) => cmd === 'act' && params.action === 'press'), false, 'never pressed');
  assert.deepEqual(relabelled.calls.find(([cmd]) => cmd === 'elementAt')[1], { x: 440, y: 75, wait: false }, 'read where the snapshot had it');

  // The same name (case, spacing and figures aside): pressed.
  for (const name of ['Follow', '  follow ']) {
    const same = hostReading({ elementAt: followAt(name) });
    const read = await same.host.observe();
    same.later(2_000);
    assert.equal((await same.host.execute({ action: 'click', id: 2 }, read.snapshot)).ok, true, name);
    assert.ok(same.calls.some(([cmd, params]) => cmd === 'act' && params.action === 'press'));
  }
  const counter = { ...NOTES, snapshot: 12, elements: [{ id: 0, role: 'button', label: 'Inbox 3', frame: frame(10, 10) }] };
  const ticking = hostReading({ snapshot: counter, elementAt: under({ role: 'AXButton', title: 'Inbox 4', frame: frame(10, 10) }) });
  const inbox = await ticking.host.observe();
  ticking.later(2_000);
  assert.equal((await ticking.host.execute({ action: 'click', id: 0 }, inbox.snapshot)).ok, true, 'a counter going up is still itself');

  // A field typed into is read again too.
  const field = hostReading({ elementAt: under({ role: 'AXTextField', subrole: 'AXSearchField', title: 'Search people', frame: frame(20, 10, 200, 24) }), focused: { element: { role: 'AXTextField' }, app: { pid: 50 } } });
  const fieldSeen = await field.host.observe();
  field.later(2_000);
  const notTyped = await field.host.execute({ action: 'type', id: 0, text: 'milk' }, fieldSeen.snapshot);
  assert.equal(notTyped.stale, true);
  assert.equal(field.calls.some(([cmd]) => cmd === 'text'), false);
});

test('a long name the driver cut short is still that control, wherever the cut fell; a different long one isn’t', async () => {
  // Review 2026-12-17: a YouTube link's name cut at a space (the driver keeps 120 characters) read as another
  // name every time, and the link was never pressed.
  const full = 'Never Gonna Give You Up Official Music Video by Rick Astley 1,600,000,000 views 15 years ago 3 minutes, 33 seconds andx more words here';
  const cut = [...full].slice(0, 120).join('');
  assert.equal(cut.at(-1), ' ', 'the cut falls on a space');
  const video = (label) => ({ ...NOTES, snapshot: 21, app: { name: 'Google Chrome', pid: 50 }, elements: [{ id: 0, role: 'link', label, depth: 5, frame: frame(400, 60, 300, 30) }] });
  const linkAt = (title) => under({ role: 'AXLink', title, frame: frame(400, 60, 300, 30) });
  const press = async (label, title) => {
    const { calls, host, later } = hostReading({ snapshot: video(label), elementAt: linkAt(title) });
    const seen = await host.observe();
    later(2_000);
    const result = await host.execute({ action: 'click', id: 0 }, seen.snapshot);
    return { result, pressed: calls.some(([cmd, params]) => cmd === 'act' && params.action === 'press') };
  };
  // The cut moved along a word at a time, on a space and between letters.
  for (let shift = 0; shift < 8; shift += 1) {
    const title = `${'x'.repeat(shift)}${full}`;
    const { result, pressed } = await press([...title].slice(0, 120).join(''), title);
    assert.deepEqual([result.ok, pressed], [true, true], `cut ${shift} along`);
  }
  // Cut mid-figure, a view count gone up since: still that link.
  const views = 'A'.repeat(100) + ' 1,600,000,000 views';
  assert.equal((await press([...views].slice(0, 120).join(''), views.replace('1,600', '1,601'))).result.ok, true);
  // Another video in its place: not the one chosen, however long.
  const other = 'Something Else Entirely Official Video by Someone 2,000 views 1 day ago and a long tail of words to pass one hundred and twenty';
  const swapped = await press(cut, other);
  assert.deepEqual([swapped.result.stale, swapped.pressed], [true, false]);
  // A short name isn't taken as the start of a longer one: "Follow" isn't "Following".
  const short = await press('Follow', 'Following');
  assert.equal(short.result.stale, true);
});

test('reading again says nothing of what isn’t that control: inside it, elsewhere, another app’s, a moment ago, or on Windows', async () => {
  const pressed = async (answers, options, wait = 2_000) => {
    const { calls, host, later } = hostReading(answers, options);
    const seen = await host.observe();
    later(wait);
    const result = await host.execute({ action: 'click', id: 2 }, seen.snapshot);
    return { result, reads: calls.filter(([cmd]) => cmd === 'elementAt').length };
  };
  // A control inside it (a smaller one in another place) names nothing of it.
  assert.equal((await pressed({ elementAt: followAt('Sam’s profile', frame(410, 65, 20, 20)) })).result.ok, true);
  // Another kind there: no verdict.
  assert.equal((await pressed({ elementAt: under({ role: 'AXLink', title: 'Sam', frame: frame(400, 60, 80, 30) }) })).result.ok, true);
  // Another app's window over it.
  assert.equal((await pressed({ elementAt: { ...followAt('Close'), app: { pid: 99, name: 'Jester' } } })).result.ok, true);
  // Nothing to say: no name of its own, or no answer.
  assert.equal((await pressed({ elementAt: followAt('') })).result.ok, true);
  assert.equal((await pressed({ elementAt: new Error('timed out') })).result.ok, true);
  // A read a moment ago: nothing is read again.
  const fresh = await pressed({ elementAt: followAt('Following') }, {}, 100);
  assert.deepEqual([fresh.result.ok, fresh.reads], [true, 0]);
  // Windows names its kinds in the user's language: not read again there.
  const windows = await pressed({ elementAt: followAt('Following') }, { platform: 'win32' });
  assert.equal(windows.reads, 0);
  // A screen the host never read has no age to go by.
  const { calls, host } = hostReading({ elementAt: followAt('Following') });
  assert.equal((await host.execute({ action: 'click', id: 2 }, NOTES)).ok, true);
  assert.equal(calls.some(([cmd]) => cmd === 'elementAt'), false);
});

test('a dialog’s OK, Return or Enter is judged by the dialog’s own words, in a window of any size', () => {
  const kind = (action, screen) => classify(action, { screen, goal: '' }).category;
  const filler = Array.from({ length: 60 }, (_, i) => ({ id: 100 + i, role: 'row', label: `File ${i}` }));
  const sheet = (question, yes) => ({
    app: { name: 'Finder' },
    window: { title: 'Downloads' },
    elements: [
      ...filler,
      { id: 1, role: 'heading', label: question },
      { id: 2, role: 'text', label: 'This item will be deleted immediately. You can’t undo this action.' },
      { id: 3, role: 'button', label: 'Cancel' },
      { id: 4, role: 'button', label: yes },
      ...filler.map((item) => ({ ...item, id: item.id + 100 }))
    ]
  });
  const deleting = sheet('Are you sure you want to delete “Taxes.pdf”?', 'OK');
  // Until 2026-12-17 only a window of 15 controls or fewer was a dialog: Enter here went ahead unasked.
  assert.equal(kind({ action: 'press', keys: 'enter' }, deleting), 'sensitive', 'Enter is the dialog’s OK');
  assert.equal(kind({ action: 'click', id: 4 }, deleting), 'sensitive', 'OK to a delete is the delete');
  assert.equal(kind({ action: 'click', id: 3 }, deleting), 'browse', 'Cancel never is');
  const replacing = { ...sheet('“notes.txt” already exists. Do you want to replace it?', 'Replace'), elements: [...filler, { id: 1, role: 'text', label: '“notes.txt” already exists. Do you want to replace it?' }, { id: 3, role: 'button', label: 'Keep Both' }, { id: 4, role: 'button', label: 'Replace' }] };
  assert.equal(kind({ action: 'click', id: 4 }, replacing), 'sensitive', 'replacing a file is losing one');
  assert.equal(kind({ action: 'press', keys: 'enter' }, replacing), 'sensitive');
  assert.equal(kind({ action: 'type', id: 99, text: 'x', enter: true }, { ...replacing, elements: [...replacing.elements, { id: 99, role: 'button', label: 'Other' }] }), 'sensitive');

  // A harmless dialog, and a big window with no dialog in it, go ahead as before.
  const saved = sheet('Your changes were saved.', 'OK');
  saved.elements = saved.elements.filter((item) => item.id !== 2);
  assert.equal(kind({ action: 'press', keys: 'enter' }, saved), 'browse');
  assert.equal(kind({ action: 'click', id: 4 }, saved), 'browse');
  const toolbar = { app: { name: 'TextEdit' }, window: { title: 'Notes' }, elements: [...filler, { id: 1, role: 'text', label: 'Replace' }, { id: 2, role: 'textfield', label: 'Replace with' }, { id: 3, role: 'button', label: 'Replace' }, { id: 4, role: 'button', label: 'Done' }] };
  assert.equal(kind({ action: 'click', id: 3 }, toolbar), 'browse', 'a find bar’s Replace is no dialog’s');
  assert.equal(kind({ action: 'press', keys: 'enter' }, toolbar), 'browse');
  // The driver's own word for a control's dialog, when it gives one, is what's judged.
  const told = { app: { name: 'Mail' }, window: { title: 'Inbox' }, elements: [...filler, { id: 1, role: 'button', label: 'OK', dialog: 'Erase deleted items in “On My Mac”? You can’t undo this.' }] };
  assert.equal(kind({ action: 'click', id: 1 }, told), 'sensitive');
  assert.equal(kind({ action: 'press', keys: 'enter' }, told), 'sensitive');
});
