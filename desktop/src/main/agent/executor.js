/**
 * The assistant, plan first: one model call says what was asked for and one to three ways to do it, before anything is
 * done (plan.js). The ways are scored on what can be checked here (common/paths.js), and the best is done, step by
 * step, stopping on what the screen proves. The model is asked again only for a step that needs eyes, or one that
 * failed.
 *
 * Every action, planned or not, goes through the same perform() as the model's (loop.js): prepared, judged on the
 * user's words and the screen as it is then, asked about if it must be. A plan can't approve anything, and a way's
 * score only orders it.
 *
 * A step that fails goes to the model, told what failed. One that stays stuck strikes that way: the others are scored
 * again on the screen as it is now, then new ones are asked for, and when two rounds get nowhere the user is asked
 * the one question that would. What was asked for is finished once, whichever way it's on: never twice.
 *
 * Last, what the plan said the screen would show is looked for, and what's missing is the next step, not a "Done".
 */

import { rankPaths } from '../../../../jester-extension/src/common/paths.js';
import { aboutTheScreen } from '../learned.js';
import { ASK_LIMITS, classify, taskCaption, validateAction } from './actions.js';
import { FIND_WAIT_MS, findNamed } from './find-named.js';
import { aborted, anotherGo, askUser, createRun, insteadOf, learnt, lookStep, modelTrouble, perform, readAgain, screenChars, shortOf, tidy, UNREADABLE, UNSURE_DONE, unseen } from './loop.js';
import { borrowed, pickPlan, PLAN_LIMITS, PLAN_SCHEMA, plannerInput, plannerPrompt, PLANNER_MS, PLANNER_TOKENS, QUESTION_PROMPT, QUESTION_SCHEMA, reactivePlan, shouldPlan, STUCK_WHYS, untilMet, validatePlan, writeTarget } from './plan.js';
import { plain, screenChanges, screenText } from './screen.js';

/** What the snapshot shows of a field's value, less a margin: the text is compared this far. */
const COMPARED_CHARS = 180;
/** Steps sent to the app in front, which must be the one the plan opened. */
const NEEDS_FRONT = new Set(['press', 'menu', 'write', 'place', 'click']);
/** Steps whose effect should show on screen: a slow app gets a second look. */
const VISIBLE_STEPS = new Set(['press', 'menu', 'click']);
const ENDS_IN_BREAK = /[\r\n\u2028\u2029]$/;
/** Text fields, whose values can show a write landed. */
const FIELD_ROLES = new Set(['textfield', 'searchfield', 'textarea', 'combobox']);
/** A failed step's wording, for the model that takes it over. */
const NOT_EMPTY = 'The field already holds other text, so nothing was written: it isn’t the new, blank field the plan expected. Don’t add to it: get to a blank one, or finish with success:false and say why.';

const failed = (why, detail) => ({ failed: { why, detail } });
/** A step by what it does: neither its words for the user nor what it's for make it another. */
const stepKey = ({ label, outcome, ...step }) => JSON.stringify(step);
const screenNow = async (run) => (run.next ? { ok: true, snapshot: run.next } : run.host.observe());

/** An address as it reads, its %20s and the like put back. */
const decoded = (url) => {
  try {
    return decodeURIComponent(String(url).replace(/\+/g, ' '));
  } catch {
    return String(url);
  }
};

/** The app in front is the one meant, by either name holding the other ("Code", "Visual Studio Code"). */
function isFront(run, snapshot) {
  const front = plain(snapshot.app?.name);
  const wanted = plain(run.expectApp);
  return !!front && (front.includes(wanted) || wanted.includes(front));
}

/** Whether `text` is in a field, by what the screen shows or, past that, by reading the field. */
async function holds(run, snapshot, text) {
  const wanted = plain(text).slice(0, COMPARED_CHARS);
  const shown = (snapshot?.elements || []).some((element) => FIELD_ROLES.has(element.role) && typeof element.value === 'string' && plain(element.value).includes(wanted));
  if (shown) return true;
  const target = writeTarget(snapshot);
  return !!target && !!(await run.host.peek?.(snapshot, target.id, text))?.contains;
}

/** A write step as the action that does it, or why it can't be done here. */
async function compileWrite(run, step, snapshot) {
  const target = writeTarget(snapshot);
  if (!target) return failed('no_field', 'There’s no field to write in on screen, so nothing was written.');
  const held = await run.host.peek?.(snapshot, target.id);
  // A field that can't be read isn't known to be empty.
  const empty = !target.value && (!run.host.peek || held?.length === 0);
  const end = step.into === 'end';
  if (!end && !empty) return failed('field_not_empty', NOT_EMPTY);
  const area = target.role === 'textarea';
  const onNewLine = end && area && !empty && !ENDS_IN_BREAK.test(held?.tail || held?.value || '');
  return { action: 'type', id: target.id, text: `${onNewLine ? '\n' : ''}${step.text}`, ...(area || end ? { mode: 'append' } : {}), ...(step.enter ? { enter: true } : {}) };
}

/** A control the plan named, and which of several: words for the model, when it's left to its eyes. */
const named = (step) => `${step.target}${step.nth ? ` (number ${step.nth} of its kind, down the screen)` : ''}`;

/** Whether a step must go to the app the plan opened, and it isn't the one this screen is of. */
const awayFrom = (run, step, snapshot) => !!run.expectApp && NEEDS_FRONT.has(step.action) && !step.app && !isFront(run, snapshot);

/**
 * A control a click step names, found with no model (find-named.js): on this screen, or, not drawn yet, when it
 * appears (host.js seek, for up to FIND_WAIT_MS). Two that fit alike is no answer, and isn't waited out; nor are names
 * only near it ("Reply All" for "Reply"). Watched for in the app the plan opened alone: another app's window come
 * forward while it's waited for ends the wait, and its controls are never matched. Mutates `seen` to the screen it
 * was found on, which is the one the click is chosen from and judged by.
 * @returns {Promise<{element:object}|{away:true}|null>}  the element; or away, another app came in front; or null:
 *   the step is the model's
 */
async function findClicked(run, step, seen) {
  const { host, signal, onStep } = run;
  const options = step.nth ? { nth: step.nth } : {};
  const found = findNamed(seen.snapshot, step.target, options);
  if (found.element) return { element: found.element };
  if (found.ambiguous || found.partial || !host.seek) {
    onStep({ phase: 'named', found: false, why: found.ambiguous ? `${found.ambiguous} alike` : found.partial ? 'only names near it' : 'not on screen' });
    return null;
  }
  const from = run.now();
  const wanted = (screen) => {
    if (awayFrom(run, step, screen)) return { away: true };
    const { element } = findNamed(screen, step.target, options);
    return element ? { element } : null;
  };
  const sought = await host.seek(wanted, { within: FIND_WAIT_MS, signal });
  if (sought.snapshot) seen.snapshot = sought.snapshot;
  const why = sought.found?.away ? 'another app in front' : sought.found ? '' : 'not on screen';
  onStep({ phase: 'named', found: !!sought.found?.element, waited: run.now() - from, why });
  return sought.found;
}

/**
 * A concrete step, done and checked with no model. Passed unconfirmed: it was
 * done, and nothing on screen says either way.
 * @returns {Promise<{passed:true, unconfirmed?:boolean}|{failed:{why:string, detail:string}}|{stop:object}|{stuck:{why:string, say:string}}>}
 */
async function directStep(run, step) {
  const { host, onStep, signal } = run;
  const seen = await screenNow(run);
  run.next = null;
  if (signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
  if (!seen.ok) {
    onStep({ phase: 'unseen', detail: tidy(seen.detail, 400) });
    return { stuck: { why: 'unseen', say: unseen(seen.detail) } };
  }
  const { snapshot } = seen;
  // Keys never go to an app that took the focus. A window placed by name needs no app in front.
  if (awayFrom(run, step, snapshot)) {
    run.next = snapshot;
    return failed('step_failed', `${run.expectApp} isn’t in front, so nothing was done.`);
  }
  const { label, outcome: _, ...concrete } = step;
  let action = step.action === 'write' ? await compileWrite(run, step, snapshot) : concrete;
  if (step.action === 'click') {
    const clicked = await findClicked(run, step, seen);
    if (signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
    // Found on a screen read while it was waited for: that screen's app is checked again, as the first one was.
    if (clicked?.away || (clicked?.element && awayFrom(run, step, seen.snapshot))) {
      run.next = seen.snapshot;
      return failed('step_failed', `${run.expectApp} isn’t in front, so nothing was done.`);
    }
    const element = clicked?.element;
    // Not one the screen settles: the model's to find, with its eyes, as any step that needs them is.
    if (!element) {
      run.next = seen.snapshot;
      return { eyes: `Click ${named(step)}` };
    }
    // Judged, and asked about if it must be, as any click is (perform): a plan approves nothing.
    action = { action: 'click', id: element.id };
  }
  if (action.failed) {
    run.next = snapshot;
    return action;
  }
  // The planner has read the screen: an address or text of its that carries something from it is asked about first.
  const carries = step.action === 'open_url' ? decoded(step.url) : step.action === 'write' ? step.text : '';
  const said = [run.goal, run.meant, ...run.said.map(({ answer }) => answer)].join(' ');
  const borrows = carries ? borrowed(carries, run.planScreen || snapshot, said, { asked: step.action === 'write' && aboutTheScreen(said) }) : '';
  const outcome = await perform(run, action, seen, { verify: true, patient: VISIBLE_STEPS.has(step.action), borrows });
  if (outcome.stop) return outcome;
  // Done once already, with the user's OK: that's this step, and it isn't done twice.
  if (outcome.repeated) return { passed: true };
  // An app that isn't installed ends it there. One that is, and didn't come forward in time, is the model's to
  // look at, as any failed step is: until 2026-12-11 every failure to open was "missing", so it never looked,
  // the new plan gave the same step back, and the task ended on an app that was by then in front.
  if (outcome.halted) return failed(step.action === 'open_app' && outcome.missing ? 'app_missing' : 'step_failed', run.lastResult?.detail || 'It didn’t work.');
  const { result } = outcome;
  // Opened, or (a window placed by name) brought forward: it's the one the next keys are for.
  if (step.action === 'open_app' || step.app) run.expectApp = step.name || step.app;
  if (step.action === 'open_url') {
    run.expectApp = '';
    // The page as it was watched coming (host.js WATCH.page), else read now.
    const after = run.next ? { ok: true, snapshot: run.next } : await host.observe();
    if (!after.ok) return { passed: true, unconfirmed: true };
    run.next = after.snapshot;
    return screenChanges(snapshot, after.snapshot).changed ? { passed: true } : failed('no_effect', 'The page didn’t open: nothing on screen changed.');
  }
  if (VISIBLE_STEPS.has(step.action)) {
    if (result.changed === false) return failed('no_effect', 'Nothing on screen changed.');
    return result.changed ? { passed: true } : { passed: true, unconfirmed: true };
  }
  if (step.action === 'write' && !result.landed) {
    // Written, but unread: typing it again could put it in twice.
    if (!(await holds(run, run.next, step.text))) return { passed: true, unconfirmed: true };
  }
  return { passed: true };
}

/**
 * The task's first read of the screen: the one got ready while the way here was gone through (host.js readAhead), when
 * it's the screen now, else read now. How it went is a step of its own, for the log's clock (step-clock.js).
 */
async function firstRead(run) {
  const { host, onStep, now } = run;
  const ahead = host.ahead ? await host.ahead().catch(() => null) : null;
  if (ahead?.seen) {
    onStep({ phase: 'ready', hit: true, saved: ahead.saved });
    return ahead.seen;
  }
  const from = now();
  const seen = await host.observe();
  if (ahead) onStep({ phase: 'ready', hit: false, why: ahead.miss, read: now() - from });
  return seen;
}

/** A step for the model's eyes: over when it says so, or when the screen does. */
async function eyesOn(run, { what, until, text, told, info, maxCalls }) {
  const start = await screenNow(run);
  if (start.ok) run.next = start.snapshot;
  // The text may be in after all (a busy app's write can land late): it's never put in twice.
  if (text && start.ok && (await holds(run, start.snapshot, text))) return { passed: true };
  // What's already on screen proves nothing: it has to appear.
  const watching = until && start.ok && !untilMet(start.snapshot, until);
  const done = text ? (screen) => holds(run, screen, text) : watching ? (screen) => untilMet(screen, until) : null;
  const { done: shown, finished, stop, stuck } = await lookStep(run, { what, done, maxCalls, info: { ...info, ...(text ? { text } : {}), ...(told ? { told } : {}) } });
  if (stop) return { stop };
  if (stuck) return { stuck };
  if (shown) return { passed: true };
  // Done as far as could be told, but unseen (loop.js finishing): said so, and nothing of it is learned (learnt).
  if (finished.ok) return { passed: true, say: finished.say, ...(finished.unconfirmed ? { unconfirmed: true } : {}) };
  // It says it can't be done. Until 2026-12-24 that was the end: "Chrome is in full screen there" was said, with
  // View › Exit Full Screen in the menu bar. It's one way that failed, and there may be another (recover).
  return { stuck: { why: 'gave_up', say: finished.say || 'I couldn’t do that.', hint: finished.say } };
}

/** One call to the planner: a plan, or the run's end, or (unusable) nothing to go on. */
async function askPlanner(run, input, { again = false, picture = null } = {}) {
  const { model, onStep, signal, platform } = run;
  run.calls += 1;
  let reply;
  try {
    reply = await model({ system: plannerPrompt(platform), prompt: JSON.stringify(input), signal, schema: PLAN_SCHEMA, asCall: true, maxOutputTokens: PLANNER_TOKENS, maxElapsedMs: PLANNER_MS, ...(picture ? { images: [picture] } : {}) });
    run.retries = 0;
  } catch (err) {
    if (aborted(err) || signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
    if (!UNREADABLE.has(err?.code) && err?.code !== 'model_timeout') return (await anotherGo(run, err)) ? askPlanner(run, input, { again, picture }) : { stop: run.end(false, modelTrouble(err)) };
    onStep({ phase: 'invalid', detail: tidy(err.message, 200), code: err.code });
    return { unusable: true };
  }
  try {
    return { plan: validatePlan(reply?.json, { said: [run.goal, run.meant, ...run.said.map(({ answer }) => answer)].join(' ') }) };
  } catch (err) {
    onStep({ phase: 'invalid', detail: tidy(err.message, 200) });
    // A plan that can't be used is told what was wrong with it, once: one bad field (a press of "8 0 * 1 5",
    // 2026-11-14) is one field from a good plan. After that, the first is done without, worked from the screen.
    if (!again) return { unusable: true };
    return askPlanner(run, { ...input, yourLastPlanWasInvalid: `${tidy(err.message, 200)} Return the plan with that put right.` });
  }
}

/** The kinds of step after which the screen isn't the one the plan was made on. */
const MOVES_ON = new Set(['open_url', 'menu', 'press', 'click', 'write', 'look']);
/** What "New" is, by key or by menu: another way to a new document isn't a second new document. */
const makesNew = (step) => (step.action === 'press' ? /^(?:cmd|ctrl|command|control)\+n$/i.test(String(step.keys).replace(/\s/g, '')) : step.action === 'menu' && /(?:^|>)\s*new\b[^>]*$/i.test(String(step.path)) && !/window|tab|folder/i.test(String(step.path)));

/**
 * What's known of each step of a path before any of it's done, for its score (common/paths.js scorePath): whether
 * what it needs is there now, comes later, or is to be worked out by eye; and whether it would need the user's yes,
 * by the same rules that will decide it then (classify), on what's known of the screen it will be on. Nothing is
 * done: a menu is looked in, never pressed, and only the app in front's.
 * @returns {Promise<{seen:string, asks?:boolean}[]>}
 */
async function checkPath(run, path, snapshot) {
  const { host, goal, platform } = run;
  const checks = [];
  /** Nothing new has been done before this step: failed once, it would fail the same way. */
  let same = true;
  let app = snapshot?.app?.name || '';
  /** The screen is still the one that was read: what a step names can be looked for on it. */
  let here = !!snapshot;
  const asks = (action, screen) => {
    try {
      return classify(action, { screen, goal, platform }).category === 'sensitive';
    } catch {
      return false;
    }
  };
  for (const step of path.steps) {
    const { label, outcome, ...action } = step;
    // A screen not read yet, as far as it's known: the app, and the control by its name.
    const guess = (elements = []) => ({ app: { name: app }, window: { title: '' }, elements });
    let check = { seen: 'now' };
    // Struck only as it was tried: after something new (Chrome taken out of full screen), the same step is another go.
    if (same && run.struckSteps.has(stepKey(step))) check = { seen: 'gone' };
    else if (step.action === 'open_app') {
      const state = host.appState ? await host.appState(step.name).catch(() => null) : null;
      if (state?.missing) check = { seen: 'gone' };
      if (plain(step.name) !== plain(app)) here = false;
      app = step.name;
    } else if (step.action === 'open_url') {
      check = insteadOf(run, step.url) ? { seen: 'gone' } : { seen: 'now', asks: asks(action, guess()) };
      app = '';
    } else if (step.action === 'menu') {
      const copy = { ...action };
      let ready = null;
      if (here && host.prepare) ready = await host.prepare(copy, snapshot).catch(() => null);
      // Looked for and not in the menus of the app that's in front, with nothing done first to put it there.
      const none = ready && !ready.ok && /^no “/.test(String(ready.detail || ''));
      check = { seen: ready?.ok ? 'now' : none ? 'gone' : 'later', asks: asks(copy, guess()) };
    } else if (step.action === 'press') {
      check = { seen: 'now', asks: asks(action, here ? snapshot : guess()) };
    } else if (step.action === 'write') {
      const target = here ? writeTarget(snapshot) : null;
      check = { seen: target ? 'now' : 'later', asks: asks({ action: 'type', text: step.text, enter: step.enter }, here ? snapshot : guess()) };
    } else if (step.action === 'click') {
      const found = here ? findNamed(snapshot, step.target, step.nth ? { nth: step.nth } : {}) : null;
      check = found?.element
        ? { seen: 'now', asks: asks({ action: 'click', id: found.element.id }, snapshot) }
        : { seen: here ? 'look' : 'later', asks: asks({ action: 'click', id: 0 }, guess([{ id: 0, role: 'button', label: step.target }])) };
    } else if (step.action === 'look') check = { seen: 'look' };
    checks.push(check);
    same = false;
    if (MOVES_ON.has(step.action)) here = false;
  }
  return checks;
}

/** The words of an answer that leaves the task there. */
const LEAVE_IT = /^\W*(?:no\b.*|stop\b.*|leave (?:it|that)\b.*|never ?mind\b.*|forget (?:it|that)\b.*|cancel\b.*|i[’']?ll do (?:it|that)\b.*|nothing)$/i;
/** Rounds of new ways with nothing more done between them, before the user is asked; and all the rounds a task may have. */
const ROUNDS = Object.freeze({ idle: 2, most: 6 });
/** A window with fewer controls than this to go on is shown to the planner as a picture too, when it can be. */
const THIN = 6;
/** How often what the plan said would show may be found missing and gone back to. */
const SHORTFALLS = 2;

/**
 * @param {object} options  loop.js's createRun's (among them inquire, for a question only the user can settle; ways,
 *   their earlier answers, which the planner gets too, as userChoices; and onChose, told each answer as it's made), and:
 * @param {boolean} [options.pick]  a search is waiting for its result to be pressed
 * @param {(labels:string[]) => (Promise<void>|void)} [options.onPlan]  awaited when a plan is made, to let it be read
 * @param {object} [options.resume]  this task as an earlier run of it left it (the result's `resume`): what was done,
 *   sent and refused stays so, and the ways that failed aren't tried first again
 * @returns {Promise<{ok:boolean, say:string, cancelled?:boolean, declined?:boolean, unanswered?:boolean, waiting?:string, actions:number, calls:number, pictures?:number, trace?:object[], chose?:{about:string, choice:string}[], resume?:object}>}
 *   pictures: how many pictures of the window went to the model, when any did; unanswered: it ended on a question of
 *   its own that went unanswered, `waiting` the question; chose (when any, however the run ended): what the user
 *   answered to a question that said what it was about, for the caller to remember and give back as `ways`; trace:
 *   none when a choice of the user's decided a step, or a way was left for another (loop.js learnt); resume (not
 *   done, and not called off): how it stands, to go on from
 *   onStep's phases also include planning, plan (labels), paths (each way and its score), step (index, total, label),
 *   switching (why: the next way) and replanning (attempt, of, why)
 */
export async function runPlannedAgent({ pick = false, onPlan = () => undefined, resume = null, ...options }) {
  const before = resume && typeof resume === 'object' ? resume : {};
  const run = createRun({ ...options, effects: before.effects, refused: before.refused, ways: [...(before.answers || []), ...(Array.isArray(options.ways) ? options.ways : [])] });
  const { goal, meant, note, previous, ways, host, onStep, signal, platform, limits, now } = run;
  /** Steps that failed as things stood: no way that starts with one is tried again (checkPath). */
  run.struckSteps = new Set();
  // Time and turns are the whole task's, however many goes it took.
  run.startedAt -= Math.min(before.spent || 0, limits.runBudgetMs / 2);

  /** What was asked for, and the places (1, 2…) of those that are done. */
  let outcomes = before.outcomes || [];
  const finished = new Set(before.finished || []);
  /** The ways tried, and why each stopped: for a planner to go round. */
  const tried = [...(before.tried || [])];
  /** The labels of the steps done, and those steps, which a new way may not do again. */
  const done = [...(before.done || [])];
  const doneSteps = new Set(before.doneSteps || []);
  let madeNew = before.madeNew || '';
  /** The steps done with nothing on screen to show for it, and what each finished: taken back if the next gets stuck. */
  const unseenSteps = new Map();
  let plan = null;

  const close = (result) => ({
    ...result,
    calls: run.calls,
    ...(run.pictures ? { pictures: run.pictures } : {}),
    // Not kept past a no or a stop: a no is an answer, and "keep going" after it would ask the same again. One that's
    // done keeps it too, for "try again, it didn't work" (disputed).
    ...(result.cancelled || result.declined
      ? {}
      : { resume: { why: result.say, did: result.did || [], outcomes, finished: [...finished], tried: tried.slice(-6), done: done.slice(-12), doneSteps: [...doneSteps], madeNew, effects: run.effects.list(), refused: [...run.refused], answers: [...new Set([...run.chose.map((item) => `${item.about}: ${item.choice}`), ...(before.answers || [])])], spent: now() - run.startedAt } })
  });
  const cancelled = () => close(run.end(false, '', { cancelled: true }));
  // What the user said stands in for the caption until the plan gives a shorter one.
  onStep({ phase: 'task', caption: taskCaption(goal), by: 'goal' });
  if (signal?.aborted) return cancelled();
  let first = await firstRead(run);
  if (!first.ok && !signal?.aborted) first = await readAgain(run, 1);
  if (signal?.aborted) return cancelled();
  if (!first.ok) {
    onStep({ phase: 'unseen', detail: tidy(first.detail, 400) });
    return close(run.end(false, unseen(first.detail)));
  }
  run.next = first.snapshot;

  /** What the planner is told: the words, and the screen as it is, within what its model takes. */
  const input = async (snapshot, replan = null) => {
    const rest = { goal, meant, platform, front: snapshot?.app?.name || '', previous, ways, note, replan };
    if (!snapshot) return plannerInput(rest);
    const macNow = host.around ? await host.around(snapshot).catch(() => '') : '';
    const chars = await screenChars(run, { ...rest, macNow }, plannerPrompt(platform));
    // Words a planned step carries are looked for on this screen, the one the planner read (directStep).
    run.planScreen = snapshot;
    return plannerInput({ ...rest, macNow, screen: screenText(snapshot, { goal: [goal, meant].filter(Boolean).join(' '), chars }) });
  };
  /** A picture for a window whose controls say too little, when one can be taken. */
  const pictured = async (snapshot) => {
    if (!run.see || (snapshot?.elements || []).length >= THIN || run.pictures >= limits.pictures) return null;
    const shot = await host.execute({ action: 'screenshot' }, snapshot, { signal, goal }).catch(() => null);
    if (shot?.snapshot) run.next = shot.snapshot;
    if (shot?.ok && shot.image) run.pictures += 1;
    return shot?.image || null;
  };

  plan = pick ? pickPlan() : reactivePlan();
  // Desktop icons moved, and a search's result to press, have one way, and it's by eye.
  const planned = shouldPlan(goal, { pick });
  // Gone on with ("keep going"): what the last go did, and what stopped it, a question nobody answered among them.
  const stoodAt = resume ? { finished: [...finished].map((place) => outcomes[place - 1]).filter(Boolean), done: [...new Set([...done, ...(before.did || [])])], tried, stuckOn: '', why: 'stopped', hint: before.why || '' } : null;
  if (planned) {
    onStep({ phase: 'planning' });
    const picture = await pictured(first.snapshot);
    const asked = await askPlanner(run, await input(run.next || first.snapshot, stoodAt), { picture, again: true });
    if (asked.stop) return close(asked.stop);
    plan = asked.plan || plan;
  }
  if (signal?.aborted) return cancelled();

  /** The ways of the plan not tried yet, and the steps of the one being done. */
  let paths = [];
  let queue = [];
  let how = '';
  let rounds = 0;
  let idleRounds = 0;
  /** How much of what was asked for is done: by its outcomes, when they're known. A step back isn't a step on. */
  const got = () => (outcomes.length ? finished.size : done.length);
  let gotAtRound = got();
  let asked = 0;
  /** The last step that passed with nothing on screen to show for it. */
  let unconfirmed = '';
  /** What the model said of the last step, which it saw through. */
  let closing = '';

  /** The run's honest end: how far it got, and why it stopped. */
  const stopped = (reason, extra = {}) => {
    // What was in the way, when the last thing said is only that it was stuck.
    const app = [...run.stuckApps].at(-1);
    if (app && /wasn’t getting anywhere/.test(reason)) reason = `${app} wouldn’t come to the front, so I stopped.`;
    if (!done.length) return close(run.end(false, reason, extra));
    const why = tidy(reason, 200).replace(/,? so I stopped\.?$/, '').replace(/[.!?…]+$/, '');
    return close(run.end(false, `I did ${done.length} of ${done.length + queue.length} steps (${done.join(', ')}), then stopped: ${why}.`, extra));
  };
  const announce = async () => {
    if (plan.task && !run.captioned) {
      run.captioned = true;
      onStep({ phase: 'task', caption: taskCaption(plan.task), by: 'plan' });
    }
    if (plan.reactive) return;
    const labels = queue.map((step) => step.label);
    onStep({ phase: 'plan', labels });
    await onPlan(labels);
  };
  /** A step a way needn't do: what it's for is finished, or it was done already and is still so. */
  const spare = (step, front) => {
    if (step.outcome && finished.has(step.outcome)) return true;
    if (madeNew && makesNew(step) && (!run.expectApp || plain(madeNew) === plain(run.expectApp))) return true;
    if (!doneSteps.has(stepKey(step))) return false;
    // An app opened before is only still open here if it's the one in front.
    return step.action !== 'open_app' || !front || plain(front).includes(plain(step.name)) || plain(step.name).includes(plain(front));
  };
  /**
   * The best of the ways left, scored on the screen as it is now; its steps become the queue. False when there's none.
   */
  const choose = async (snapshot) => {
    const left = paths.map((path) => ({ ...path, steps: path.steps.filter((step) => !spare(step, snapshot?.app?.name)) })).filter((path) => path.steps.length);
    const checked = new Map();
    for (const path of left) checked.set(path, await checkPath(run, path, snapshot));
    const needed = outcomes.map((_, place) => place + 1).filter((place) => !finished.has(place));
    let { best, dropped } = rankPaths(left, { needed, check: (step, index, path) => checked.get(path)[index] });
    // Every way leaves something out: the best of them, with what it leaves out to be done by eye after.
    if (!best.length && dropped.some(({ why }) => why === 'outcome')) {
      ({ best } = rankPaths(left, { check: (step, index, path) => checked.get(path)[index] }));
      if (best.length) {
        const { path } = best[0];
        const added = needed.filter((place) => !path.covers?.includes(place)).map((place) => ({ label: tidy(outcomes[place - 1], PLAN_LIMITS.label), action: 'look', what: outcomes[place - 1], outcome: place }));
        best[0] = { ...best[0], path: { ...path, steps: [...path.steps, ...added].slice(0, PLAN_LIMITS.steps + added.length) } };
      }
    }
    if (left.length > 1) onStep({ phase: 'paths', paths: [...best.map(({ path, score }) => `${path.how || 'one way'} ${score.toFixed(2)}`), ...dropped.map(({ path, why }) => `${path.how || 'one way'} dropped (${why})`)] });
    if (!best.length) return false;
    const [{ path }] = best;
    how = path.how;
    queue = path.steps;
    paths = paths.filter((other) => other.how !== path.how || JSON.stringify(other.steps.map(stepKey)) !== path.key);
    return true;
  };
  /** A plan taken up: its ways, each known by its steps, those that are the same as one already tried left out. */
  const take = (fresh) => {
    plan = fresh;
    if (fresh.outcomes?.length && !outcomes.length) outcomes = fresh.outcomes;
    else if (fresh.outcomes?.length && !finished.size) outcomes = fresh.outcomes;
    else if (JSON.stringify(fresh.outcomes) !== JSON.stringify(outcomes)) for (const path of fresh.paths) {
      // What's left, listed anew: its numbers aren't the first list's, so nothing is taken for finished by them.
      delete path.covers;
      for (const step of path.steps) delete step.outcome;
    }
    if (fresh.doneWhen?.length) run.doneWhen = fresh.doneWhen;
    paths = fresh.paths.map((path) => ({ ...path, key: JSON.stringify(path.steps.map(stepKey)) }));
  };
  take(plan);
  if (plan.blocked && !paths.length) return close(run.end(false, plan.blocked));
  if (!(await choose(run.next || first.snapshot))) {
    // Nothing it planned can be done here (an app not installed): the ways are asked for again, told so.
    const [none] = paths;
    queue = none ? none.steps.filter((step) => !spare(step)) : reactivePlan().paths[0].steps;
    paths = paths.slice(1);
  }
  await announce();

  /**
   * On from a step that's stuck: that way struck, the next best of the others, else new ways asked for, else the one
   * question that would let it go on.
   * @returns {Promise<{on:true}|{result:object}>}
   */
  const recover = async (step, { why, say, hint }) => {
    // An app that wouldn't come forward may the next time: only what can't change is struck for good.
    if (step.action !== 'open_app' && step.action !== 'look') run.struckSteps.add(stepKey(step));
    if (step.action === 'open_app' && why === 'app_missing') run.struckSteps.add(stepKey(step));
    tried.push(tidy(`${how ? `${how}: ` : ''}${step.label || 'worked from the screen'} (${hint || say || why})`, 240));
    run.switched = true;
    // What showed nothing isn't counted on now that the step after it is stuck: it may be why.
    for (const place of unseenSteps.values()) finished.delete(place);
    const soFar = done.map((label) => (unseenSteps.has(label) ? `${label} (nothing showed for it)` : label));
    if (got() > gotAtRound) idleRounds = 0;
    gotAtRound = got();
    const seen = await readAgain(run, 1);
    if (signal?.aborted) return { result: cancelled() };
    if (seen.ok) run.next = seen.snapshot;
    const front = seen.snapshot;
    if (paths.length && (await choose(front))) {
      onStep({ phase: 'switching', why: how || 'another way', left: paths.length });
      await announce();
      return { on: true };
    }
    if (plan.reactive && !planned) return { result: stopped(say) };
    if (run.calls >= limits.maxModelCalls || rounds >= ROUNDS.most) return { result: stopped(say) };
    const report = { finished: [...finished].map((place) => outcomes[place - 1]).filter(Boolean), done: soFar, tried: tried.slice(-6), stuckOn: step.label, why, hint: hint || say };
    if (idleRounds >= (limits.replans ?? ROUNDS.idle)) {
      // Every way it can think of has been tried: the user may know what's in the way.
      if (asked >= 1 || !run.inquire) return { result: stopped(say) };
      asked += 1;
      const question = await stuckQuestion(run, { report, input: await input(front) });
      if (signal?.aborted) return { result: cancelled() };
      const outcome = await askUser(run, { action: 'ask', ...question }, { extra: true });
      if (outcome.stop) return { result: close(outcome.stop) };
      const { answer } = run.said.at(-1);
      if (LEAVE_IT.test(answer)) return { result: close(run.end(false, 'Okay, I left it there.', { declined: true })) };
      report.userSaid = { asked: question.question, answered: answer };
      run.struckSteps.clear();
      idleRounds = 0;
    }
    rounds += 1;
    idleRounds += 1;
    onStep({ phase: 'replanning', attempt: rounds, of: ROUNDS.most, why });
    const picture = await pictured(front);
    const reply = await askPlanner(run, await input(run.next || front, report), { again: true, picture });
    // The model not answering now isn't why the step failed: that's what's said.
    if (reply.stop) return { result: reply.stop.cancelled ? close(reply.stop) : stopped(say) };
    if (signal?.aborted) return { result: cancelled() };
    if (!reply.plan) return { result: stopped(say) };
    if (reply.plan.blocked && !reply.plan.paths.length) return { result: stopped(reply.plan.blocked) };
    take(reply.plan);
    if (await choose(run.next || front)) {
      await announce();
      return { on: true };
    }
    // Only ways that can't be done, or are done: as good as none. Round again, which comes to the question.
    return recover({ label: step.label, action: 'look', what: step.label }, { why, say, hint });
  };

  for (;;) {
    while (queue.length) {
      if (signal?.aborted) return cancelled();
      if (run.actions >= limits.maxActions || now() - run.startedAt > limits.runBudgetMs) return stopped('That was taking too many steps, so I stopped.');
      const [step] = queue;
      const index = done.length + 1;
      const total = done.length + queue.length;
      if (step.label) onStep({ phase: 'step', index, total, label: step.label });
      const info = { step: `${index} of ${total}`, ...(total > 1 ? { planned: [...done, ...queue.map(({ label }) => label)] } : {}) };
      const stepCalls = plan.reactive ? Infinity : limits.stepCalls;

      let outcome = step.action === 'look' ? await eyesOn(run, { what: step.what, until: step.until, info, maxCalls: stepCalls }) : await directStep(run, step);
      // A control the plan named, that the screen didn't settle: found by the model's eyes instead, as before click steps.
      if (outcome.eyes) outcome = await eyesOn(run, { what: outcome.eyes, info, maxCalls: stepCalls });
      // A step that failed is the model's, told why, unless it's an app that isn't there, or another way is waiting.
      if (outcome.failed && outcome.failed.why !== 'app_missing') {
        const { why, detail } = outcome.failed;
        const told = { action: step.label, ok: false, detail: tidy(detail, 240) };
        const taken = await eyesOn(run, { what: step.label, text: step.action === 'write' ? step.text : '', told, info, maxCalls: stepCalls });
        outcome = taken.stuck ? { stuck: { ...taken.stuck, why: STUCK_WHYS.includes(taken.stuck.why) && taken.stuck.why !== 'gave_up' ? why : taken.stuck.why, hint: taken.stuck.hint || detail } } : taken;
      } else if (outcome.failed) {
        outcome = { stuck: { why: outcome.failed.why, say: outcome.failed.detail, hint: outcome.failed.detail } };
      }
      if (outcome.stop) return close(outcome.stop);

      if (outcome.passed) {
        done.push(step.label);
        doneSteps.add(stepKey(step));
        // ⌘N that showed nothing may have made nothing: File › New is still a way then.
        if (makesNew(step) && !outcome.unconfirmed) madeNew = run.expectApp || run.next?.app?.name || 'here';
        queue = queue.slice(1);
        // The last step for something asked for: it's done, whichever way the rest goes.
        if (step.outcome && !queue.some((next) => next.outcome === step.outcome)) finished.add(step.outcome);
        if (outcome.unconfirmed) unseenSteps.set(step.label, step.outcome);
        closing = outcome.say || '';
        if (outcome.unconfirmed) unconfirmed = step.label;
        continue;
      }

      if (!STUCK_WHYS.includes(outcome.stuck.why)) return stopped(outcome.stuck.say);
      if (signal?.aborted) return cancelled();
      const next = await recover(step, outcome.stuck);
      if (next.result) return next.result;
    }

    if (signal?.aborted) return cancelled();
    // What the plan said would show, looked for: what isn't there is the next step, not a "Done".
    const missing = await shortOf(run);
    if (signal?.aborted) return cancelled();
    if (!missing.length) break;
    if (run.shortfalls >= SHORTFALLS || run.calls >= limits.maxModelCalls) {
      run.unconfirmed = true;
      return close(run.end(true, `${UNSURE_DONE} What I can’t see: ${missing.join('; ')}.`, { unconfirmed: true }));
    }
    run.shortfalls += 1;
    const what = tidy(`The screen doesn’t show this yet: ${missing.join('; ')}. Look at how it is now, and do what’s left for it. If it is so already, finish.`, 300);
    queue = [{ label: tidy(missing[0], PLAN_LIMITS.label), action: 'look', what }];
    unconfirmed = '';
  }

  const say = closing || (unconfirmed && !run.doneWhen.length ? `I did “${unconfirmed}”, but it doesn’t show on screen, so I can’t be sure it took.` : plan.say) || 'Done.';
  return close(run.end(true, say, { ...learnt(run), ...(run.unconfirmed ? { unconfirmed: true } : {}) }));
}

/**
 * A task that ended "done", and the user says it didn't work: what the next go starts from. Nothing it counted as
 * finished is counted now, and the way it went is one that was tried. What it sent, bought or deleted is still
 * written down, as something that may have happened: asked about before it's done again, never just repeated.
 * @param {object} resume  that run's
 */
export function disputed(resume) {
  const { done = [], tried = [], effects = [], refused = [], answers = [] } = resume || {};
  return {
    why: 'The user says it didn’t work. Look at how things are now before doing any of it again.',
    tried: [...tried, tidy(`${done.join(', ') || 'the last way'} (I said it was done, and the user says it didn’t work)`, 240)].slice(-6),
    effects: effects.map((one) => ({ ...one, state: 'uncertain' })),
    refused, answers, spent: 0
  };
}

/** The question for the user when every way has failed: the model's, from how it went, or a plain one of our own. */
async function stuckQuestion(run, { report, input }) {
  const plainly = { question: `I couldn’t ${report.stuckOn ? `do “${tidy(report.stuckOn, 60)}”` : 'finish that'}. Should I try again, or leave it`, options: ['Try again', 'Leave it'] };
  run.calls += 1;
  try {
    const reply = await run.model({ system: QUESTION_PROMPT, prompt: JSON.stringify({ ...input, replan: report }), signal: run.signal, schema: QUESTION_SCHEMA, asCall: true });
    const { question, options } = reply?.json || {};
    // Checked as the model's own questions are (actions.js): never one that asks for a secret.
    return validateAction({ action: 'ask', question, options: Array.isArray(options) && options.length > 1 ? options.slice(0, ASK_LIMITS.options) : plainly.options }) && { question, options: Array.isArray(options) && options.length > 1 ? options.slice(0, ASK_LIMITS.options) : plainly.options };
  } catch {
    return plainly;
  }
}
