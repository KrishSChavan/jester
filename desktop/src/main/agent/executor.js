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

import { placesOf, rankPaths, sameText } from '../../../../jester-extension/src/common/paths.js';
import { aboutTheScreen } from '../learned.js';
import { parseShortcut } from '../os-actions.js';
import { ASK_LIMITS, browserApp, classify, menuPath, notTheMessage, searchBox, taskCaption, validateAction, writesMessage } from './actions.js';
import { FIND_WAIT_MS, findNamed as findIn } from './find-named.js';
import { namedElements } from './landmarks.js';
import { aborted, anotherGo, askUser, createRun, insteadOf, insteadOfNamed, learnt, lookStep, modelTrouble, perform, readAgain, remember, screenChars, screenOf, shortOf, showedNothing, tidy, UNREADABLE, UNSURE_DONE, unseen, unsureSay } from './loop.js';
import { whereIs, whoseWindow } from './outbox.js';
import { borrowed, pickPlan, PLAN_LIMITS, PLAN_SCHEMA, plannerInput, plannerPrompt, PLANNER_MS, PLANNER_TOKENS, QUESTION_PROMPT, QUESTION_SCHEMA, reactivePlan, shouldPlan, STUCK_WHYS, untilMet, validatePlan, WEB_PLAN_SCHEMA, writeTarget } from './plan.js';
import { hasWord, plain, screenChanges } from './screen.js';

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
const stepKey = ({ label, outcome, places, ...step }) => JSON.stringify(step);
const screenNow = async (run) => (run.next ? { ok: true, snapshot: run.next } : run.host.observe());

/** A control by name, as the planner read it: by the name its landmark gives one that has none of its own, too. */
const findNamed = (snapshot, target, options) => {
  const found = findIn({ ...snapshot, elements: namedElements(snapshot) }, target, options);
  // Or by the hint in it ("Enter your zip"), which the name beside it would hide.
  return found.none ? findIn(snapshot, target, options) : found;
};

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

/** Whether what a step writes is to look for something: it begins by saying so, or comes straight after the shortcut that finds. */
const looking = (run, step) => {
  const before = run.trace.at(-1)?.action;
  return TO_FIND.test(step.label) || (before?.action === 'press' && FINDS.test(String(before.keys).replace(/\s/g, '')));
};
const TO_FIND = /^\s*(?:search|find|filter|look (?:up|for))\b/i;
const FINDS = /^(?:cmd|command|ctrl|control|meta|super)\+f$/i;

/** A write step as the action that does it, or why it can't be done here. */
async function compileWrite(run, step, snapshot) {
  let target = writeTarget(snapshot);
  // Something to be looked for, and the cursor still in the message box: ⌘F that did nothing had "Sam Lee" typed there,
  // and sent, to whoever's chat was open (path-check, 2026-12-24, 1 in 9). It goes in the search box when there's one.
  if (target && writesMessage(snapshot, target) && looking(run, step)) {
    const boxes = (snapshot.elements || []).filter((element) => FIELD_ROLES.has(element.role) && !element.disabled && searchBox(element));
    if (boxes.length !== 1) return failed('no_field', 'The cursor is in the message box, not a search box, so nothing was written: get to the search box first.');
    target = boxes[0];
  }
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
 * What a planned step carries that the user never said, and where it's from: the screen the plan was made on, or a page
 * in Chrome, by what was found there or by what was said of a part that didn't work.
 */
function carried(run, text, screen, { write = false } = {}) {
  if (!text) return { borrows: '', from: '' };
  const said = [run.goal, run.meant, ...run.said.map(({ answer }) => answer)].join(' ');
  const asked = write && aboutTheScreen(said);
  const shown = borrowed(text, screen, said, { asked, more: run.planAround, blind: run.planPictured });
  if (shown) return { borrows: shown, from: 'your screen' };
  const found = (run.fromWeb && borrowed(text, null, said, { asked, more: run.fromWeb })) || (run.webHeard && borrowed(text, null, said, { asked, more: run.webHeard, facts: true })) || '';
  return { borrows: found, from: 'a page in Chrome' };
}

/** Keys that only move the caret, or the focus. */
const CARET = /^(?:(?:cmd|command|ctrl|control|alt|option|shift)\+)*(?:up|down|left|right|home|end|pageup|pagedown|tab|enter|return|escape)$/i;
/** Whether a step right after a part done in Chrome is for the app the user was in: on the way to words written there. */
const onTheWayBack = (step, rest, screen) => {
  const next = rest.find(({ action }) => !['press', 'menu', 'click'].includes(action));
  if (next?.action !== 'write') return false;
  if (step.action === 'press') return CARET.test(String(step.keys).replace(/\s/g, ''));
  if (step.action === 'click') return !findNamed(screen, step.target, step.nth ? { nth: step.nth } : {}).element;
  return step.action === 'menu' && !!step.outcome && step.outcome === next.outcome;
};

/**
 * A concrete step, done and checked with no model. Passed unconfirmed: it was
 * done, and nothing on screen says either way.
 * @returns {Promise<{passed:true, unconfirmed?:boolean}|{failed:{why:string, detail:string}}|{stop:object}|{stuck:{why:string, say:string}}>}
 */
async function directStep(run, step, rest = []) {
  const { host, onStep, signal } = run;
  let seen = await screenNow(run);
  run.next = null;
  if (signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
  // A part done in Chrome left Chrome in front: the app this is for comes back first. Until 2026-12-24 a note's words
  // went into the page's own box (its review).
  // Unless it's for Chrome itself, which the plan is told is in front ("bookmark it"): only words to be written go back
  // to an app the plan never opened. ⌘D went to Finder, and copied the file selected there (its review).
  // One only on the way to those words ("to the end", then written) goes back with them, and any other leaves them to:
  // forgotten at the first key, the note's words were typed in the page after all (its last review).
  const onPage = !!run.backTo && seen.ok && !run.backOpened && step.action !== 'write' && !onTheWayBack(step, rest, seen.snapshot);
  if (onPage) run.expectApp = '';
  else if (run.backTo) run.expectApp = run.backTo;
  if (run.backTo && !onPage && seen.ok && awayFrom(run, step, seen.snapshot)) {
    const back = await perform(run, { action: 'open_app', name: run.backTo }, seen, { verify: true, planned: true });
    if (back.stop) return back;
    seen = await screenNow(run);
    run.next = null;
    if (signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
  }
  if (seen.ok && !(onPage && ['press', 'menu', 'click'].includes(step.action))) run.backTo = '';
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
  const { label, outcome: _, places, ...concrete } = step;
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
  const { borrows, from } = carried(run, carries, run.planScreen || snapshot, { write: step.action === 'write' });
  const outcome = await perform(run, action, seen, { verify: true, patient: VISIBLE_STEPS.has(step.action), borrows, from, planned: true });
  if (outcome.stop) return outcome;
  // Done once already, with the user's OK: that's this step, and it isn't done twice.
  // Unless it was for another thing asked for: "text Mom I'm home and text Dad I'm home", with Dad's chat not opened
  // after all, was both of them done with Dad never written to.
  if (outcome.repeated) {
    const was = run.sentFor.get(outcome.key);
    if (!was || !step.outcome || was === step.outcome) return { passed: true, before: true };
    run.next = seen.snapshot;
    return failed('step_failed', `That was sent already in what’s open now (${tidy(seen.snapshot.window?.title, 60) || 'this window'}), for another part of what was asked. This one is for someone or somewhere else: open that first.`);
  }
  // An app that isn't installed ends it there. One that is, and didn't come forward in time, is the model's to
  // look at, as any failed step is: until 2026-12-11 every failure to open was "missing", so it never looked,
  // the new plan gave the same step back, and the task ended on an app that was by then in front.
  if (outcome.halted) return failed(step.action === 'open_app' && outcome.missing ? 'app_missing' : 'step_failed', run.lastResult?.detail || 'It didn’t work.');
  const { result } = outcome;
  // Opened, or (a window placed by name) brought forward: it's the one the next keys are for.
  if (step.action === 'open_app' || step.app) run.expectApp = run.opened = step.name || step.app;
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
async function eyesOn(run, { what, until, text, enter = false, told, info, maxCalls }) {
  const start = await screenNow(run);
  if (start.ok) run.next = start.snapshot;
  // The text may be in after all (a busy app's write can land late): it's never put in twice.
  const typed = !!text && start.ok && (await holds(run, start.snapshot, text));
  // Typed isn't sent: one with Enter after it is done when that's pressed, which the text in its field doesn't show.
  // Until its review (2026-12-24) it did, and "Sent." was said of a message still in the box.
  if (typed && !enter) return { passed: true };
  if (typed) {
    what = `${what}: the text is in its field already, so never type it again. All that's left is Enter: press it, unless the screen shows it has gone`;
    text = '';
  }
  // What's already on screen proves nothing: it has to appear.
  const watching = until && start.ok && !untilMet(start.snapshot, until);
  const done = text && !enter ? (screen) => holds(run, screen, text) : watching ? (screen) => untilMet(screen, until) : null;
  const { done: shown, finished, stop, stuck } = await lookStep(run, { what, done, maxCalls, info: { ...info, ...(text ? { text } : {}), ...(told ? { told } : {}) } });
  if (stop) return { stop };
  if (stuck) return { stuck };
  if (shown) return { passed: true };
  // Done as far as could be told, but unseen (loop.js finishing): said so, and nothing of it is learned (learnt).
  if (finished.ok) return { passed: true, say: finished.say, ...(finished.unconfirmed || finished.unseen ? { unconfirmed: true } : {}) };
  // It says it can't be done. Until 2026-12-24 that was the end: "Chrome is in full screen there" was said, with
  // View › Exit Full Screen in the menu bar. It's one way that failed, and there may be another (recover).
  return { stuck: { why: 'gave_up', say: finished.say || 'I couldn’t do that.', hint: finished.say } };
}

/** How much of what the Chrome agent found is told to the steps after it. */
const FROM_WEB_CHARS = 2400;
/** How many questions of the Chrome agent's own a part may come to before it's one that didn't work. */
const WEB_QUESTIONS = 2;
/** What was sent, bought or deleted, as the Chrome agent has it (its keys say where, to whom and what): not a step's own words. */
const effectsFor = (run) => run.effects.list().filter(({ key }) => partsOf(key).length > 3);
/** An effect's key, read (paths.js effectKey): its kind, where, to whom, and the text. */
function partsOf(key) {
  try {
    return JSON.parse(key);
  } catch {
    return [];
  }
}

/**
 * A part of the task done on websites, by the linked Chrome extension's agent: it reads the pages, asks before what it
 * must (on this task's pill), checks its own work, and hands back what it found. It goes by the user's own words, with
 * this part as what they come to here. What pages say comes back as data, for the steps after it.
 *
 * How it ended there is how it ended: a no, a question nobody answered and a Stop in Chrome end the task, as they do
 * anywhere. Until its review (2026-12-24) all three came back as a part that didn't work, and it was done again.
 */
async function webStep(run, step, asked = 0) {
  const { signal, onStep, now } = run;
  const label = `${tidy(step.what, 80)} (in Chrome)`;
  const app = insteadOfNamed(run, step);
  // It wouldn't come forward the last time: tried once more before it's held against it.
  if (run.web && app && run.retryApps.delete(app)) {
    const seen = await screenNow(run);
    const opened = seen.ok ? await perform(run, { action: 'open_app', name: app }, seen, { verify: true, planned: true }) : {};
    if (opened.stop) return opened;
    if (!run.stuckApps.has(app)) return { stuck: { why: 'gave_up', say: `${app} is open now: this is for it, not its website.` } };
  }
  if (!run.web || app) return { stuck: { why: 'gave_up', say: app ? `${app} didn’t come to the front, and its website isn’t what you asked for.` : 'Chrome isn’t linked.' } };
  const { borrows, from: where } = carried(run, asked ? '' : step.what, run.planScreen);
  if (borrows) {
    const question = `It uses “${tidy(borrows, 60)}”, from ${where}, which you didn’t mention. Should I do this in Chrome: ${tidy(step.what, 120)}`;
    onStep({ phase: 'asking', label: question });
    const from = now();
    const approved = await run.confirm({ label: question, reason: 'it takes something from the screen to a website' });
    run.startedAt += now() - from;
    if (signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
    if (approved === null) return { stop: run.end(false, `I’m waiting for your OK: ${question}? Say “keep going” and I’ll ask again.`, { unanswered: true, waiting: question }) };
    if (approved !== true) return { stop: run.end(false, 'Okay, I didn’t do that.', { declined: true }) };
  }
  // What was being worked in, for the steps after: Chrome will be what's in front.
  run.backOpened = !!run.opened;
  const front = run.expectApp || (await screenNow(run)).snapshot?.app?.name || '';
  onStep({ phase: 'acting', label });
  run.actions += 1;
  // A site they said no to stays so in there too, and what was sent, here or there, isn't sent again.
  const refused = [...new Set([...(run.webTried?.refused || []), ...run.refused])];
  const effects = effectsFor(run);
  const tried = run.webTried || refused.length || effects.length ? { ...(run.webTried || {}), refused, effects, ...(run.disputed ? { disputed: true } : {}) } : null;
  const ways = [...run.said.filter(({ web }) => web).map(({ web, answer }) => `${web}: ${answer}`), ...run.chose.map(({ about, choice }) => `${about}: ${choice}`), ...run.ways];
  // Not the background search: it's the page's own work that's wanted, and a search may only ask back which was meant.
  const result = await run.web(run.goal, { signal, meant: step.what, skipResearch: true, ways, ...(tried ? { tried } : {}) }).catch((err) => (aborted(err) ? null : { ok: false, text: tidy(err?.message, 200) }));
  if (signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
  // The time they took to answer in there isn't the task's.
  if (result?.waited > 0) run.startedAt += Math.min(result.waited, now() - run.startedAt);
  // The page in front isn't the screen as it was, and the pointer was the user's meanwhile.
  run.next = null;
  run.host.apart?.();
  run.expectApp = run.backTo = browserApp(front) ? '' : front;
  // Where a page's things are another day is anyone's guess: nothing of it is learned.
  run.pointed = true;
  if (result?.tried) {
    const { effects: did, ...learned } = result.tried;
    run.webTried = learned;
    run.effects.join(did);
    // Written here and sent from there, it's not waiting here any more; another message is.
    for (const { key } of did || []) {
      const [kind, , , text] = partsOf(key);
      if (kind === 'send' && text && !effects.some((one) => one.key === key)) run.outbox.left(text);
    }
  }
  for (const site of result?.tried?.refused || []) run.refused.add(site);
  for (const { about, choice } of result?.chose || []) run.chose = [...run.chose.filter((one) => one.about !== about), { about, choice }];
  if (result?.chose?.length) run.forked = true;
  const ok = result?.ok === true && !result.clarification;
  const says = String(result?.text || '').replace(/\s+/g, ' ').trim();
  const did = (result?.did || []).map((line) => tidy(line, 160));
  onStep({ phase: 'acted', label, ok, detail: ok ? '' : tidy(says || 'it was stopped', 160) });
  run.lastResult = { action: label, ok, detail: tidy(says, 240) };
  remember(run.memory, label, run.lastResult, false);
  if (ok) {
    run.fromWeb = [run.fromWeb, String(result.answer || says)].filter(Boolean).join('\n').slice(-FROM_WEB_CHARS);
    run.webDid.push(`In Chrome: ${tidy(step.what, 120)}`);
    run.lastDone = label;
    run.lastStep = { changed: true, unseen: false, sensitive: false, quiet: false, toggle: false, sent: false };
    run.lastKey = '';
    return { passed: true, say: says, ...(result.unconfirmed ? { unconfirmed: true } : {}) };
  }
  // A page's words, however the part ended: what a later step carries of them is asked about (plan.js borrowed).
  run.webHeard = [run.webHeard, says, ...did].filter(Boolean).join('\n').slice(-FROM_WEB_CHARS);
  run.webDid.push(...did.map((line) => `In Chrome: ${line}`));
  if (result?.declined) return { stop: run.end(false, says || 'Okay, I didn’t do that.', { declined: true }) };
  if (result?.unanswered) return { stop: run.end(false, `I’m waiting for your answer: ${tidy(result.unanswered, 200).replace(/[?.!]+$/, '')}? Say “keep going” and I’ll ask again.`, { unanswered: true, waiting: tidy(result.unanswered, 200) }) };
  if (!result || result.cancelled) return { stop: run.end(false, '', { cancelled: true }) };
  if (result.clarification?.question && asked < WEB_QUESTIONS) {
    // It needs to know which was meant: the user's to say, never what was found.
    const { question, options = [] } = result.clarification;
    const answered = await askUser(run, { action: 'ask', question, options }, { extra: true });
    if (answered.stop) return answered;
    run.said.at(-1).web = tidy(question, 80).replace(/[?.!]+$/, '');
    return webStep(run, step, asked + 1);
  }
  return { stuck: { why: 'gave_up', say: says || 'The part in Chrome didn’t work.', hint: [says, did.length ? `Done there already: ${did.join('; ')}` : ''].filter(Boolean).join(' ') } };
}

/** One call to the planner: a plan, or the run's end, or (unusable) nothing to go on. */
async function askPlanner(run, input, { again = false, picture = null } = {}) {
  const { model, onStep, signal, platform } = run;
  const web = !!run.web;
  run.calls += 1;
  let reply;
  try {
    reply = await model({ system: plannerPrompt(platform, { web }), prompt: JSON.stringify(input), signal, schema: web ? WEB_PLAN_SCHEMA : PLAN_SCHEMA, asCall: true, maxOutputTokens: PLANNER_TOKENS, maxElapsedMs: PLANNER_MS, ...(picture ? { images: [picture] } : {}) });
    run.retries = 0;
  } catch (err) {
    if (aborted(err) || signal?.aborted) return { stop: run.end(false, '', { cancelled: true }) };
    if (!UNREADABLE.has(err?.code) && err?.code !== 'model_timeout') return (await anotherGo(run, err)) ? askPlanner(run, input, { again, picture }) : { stop: run.end(false, modelTrouble(err)) };
    onStep({ phase: 'invalid', detail: tidy(err.message, 200), code: err.code });
    return { unusable: true };
  }
  try {
    return { plan: validatePlan(reply?.json, { said: [run.goal, run.meant, ...run.said.map(({ answer }) => answer)].join(' '), web }) };
  } catch (err) {
    onStep({ phase: 'invalid', detail: tidy(err.message, 200) });
    // A plan that can't be used is told what was wrong with it, once: one bad field (a press of "8 0 * 1 5",
    // 2026-11-14) is one field from a good plan. After that, the first is done without, worked from the screen.
    if (!again) return { unusable: true };
    return askPlanner(run, { ...input, yourLastPlanWasInvalid: `${tidy(err.message, 200)} Return the plan with that put right.` });
  }
}

/** A step that only gets to where another is done: an app opened, a thing opened or found. Attaching a file, or choosing an account, isn't. */
const OPENS = /^\s*(?:open|find|go (?:to|into|back)|search|look for|bring|show|focus|start|click (?:in|into|on))\b/i;
/** What such a step says that isn't whom or what it opens. */
const OPENS_BY = new Set('open find go to into back search look for bring show focus start click in on the a an of from with at by up his her their my latest last first newest recent top unread new email mail message chat conversation thread list inbox field box button result row item link app window page tab contact name'.split(' '));
/** Whom or what a step opens, in the words that say so: "First email from Sam in the message list" is Sam's. */
const opened = (one) => (plain(one.target || one.what).replace(/[’']s\b/g, '').match(/[\p{L}\p{N}]+/gu) || []).filter((word) => !OPENS_BY.has(word));
/** Return pressed, or Send: whether a message went by it is for what was seen after (outbox.js), in `sent`. */
const sendsIt = ({ action, target }) => (action.action === 'press' ? parseShortcut(action.keys)?.key === 'enter' : action.action === 'click' && /^\s*send\b/i.test(target?.label || ''));

/** Whether two shortcuts are one, however they're written: "command+r", "cmd+R". */
const sameKeys = (one, other) => {
  const [a, b] = [one, other].map(parseShortcut).map((plan) => plan && [...plan.modifiers].sort().concat(plan.key).join('+'));
  return !!a && a === b;
};
const isTab = (one) => one.action === 'press' && parseShortcut(one.keys)?.key === 'tab';

/** Whether what was done is this step of the plan's: the control by its name, the same command, a new one of the same thing. */
function isStep({ action, target }, one) {
  const makes = makesNew(action);
  if (makes) return makesNew(one) === makes;
  if (action.action === 'menu') return one.action === 'menu' && plain(menuPath(one.path).join('>')) === plain(menuPath(action.path || '').join('>'));
  const name = plain(target?.label);
  // The same shortcut. Return isn't one: what it does is told by what went (`sent`).
  if (action.action === 'press') return one.action === 'press' && parseShortcut(action.keys)?.key !== 'enter' && sameKeys(action.keys, one.keys);
  if (action.action !== 'click' || !name) return false;
  if (one.action === 'click') return !one.nth && !!findIn({ elements: [{ id: 0, ...target }] }, one.target).element;
  return ['press', 'menu'].includes(one.action) && plain(one.label) === name;
}

/**
 * How many of the steps still to come were done along with one the model did by eye: told to open Sam's email, it
 * opened it, pressed Reply and wrote the reply; then the plan's own Reply and its own writing were done after it, and
 * there were two (2026-12-24). Only what was seen done, in the plan's order: the next step's control by its name, its
 * new document, its text word for word. Never what the step itself was for ("text Mom I'm home", with the same to Dad
 * still to come), nor a text in another app than the plan would write it in.
 *
 * Steps between it and a text that was written are passed only as ways of getting there, for the same thing asked for.
 * Until its review (2026-12-24) anything between was, and an email went without the file that was to be attached.
 * Until 2026-12-24 any Return counted as the message sent: the one that picked Sam in the To field struck off the plan's
 * Send, and "All done." was said of an email still open. Now it's only one seen to have gone (loop.js noteMessage).
 * @param {{action:object, target?:object, app?:string, sent?:boolean}[]} acts  what was done for the step (loop.js
 *   traced); sent: a message went by it, or (false) was to and stayed in its box
 * @param {object} step  the step
 * @param {object[]} coming  the steps after it
 */
export function aheadOf(acts, step, coming) {
  const about = plain(`${step.label || ''} ${step.what || step.target || ''}`);
  const own = (text) => (step.action === 'write' && sameText(step.text) === text) || ` ${sameText(about)} `.includes(` ${text} `);
  const did = acts.map(({ action, target }) => plain(`${target?.label || ''} ${action.text || ''}`)).join('\n');
  const made = new Set();
  let past = 0;
  /** The text last written has been sent, and no step of the plan's has been passed for that yet. */
  let sent = false;
  /** A text the plan sends as it writes it, written and not sent yet: its place. */
  let waiting = -1;
  for (const [turn, act] of acts.entries()) {
    const { action, target } = act;
    if (action.action === 'type') {
      const text = sameText(action.text);
      waiting = -1;
      sent = act.sent === true;
      const at = !text || own(text) ? -1 : coming.findIndex((one, index) => index >= past && one.action === 'write' && sameText(one.text) === text);
      const app = coming.slice(0, Math.max(0, at)).findLast((one) => one.action === 'open_app')?.name;
      const onTheWay = (one) => {
        if (makesNew(one)) return made.has(makesNew(one));
        if (acts.slice(0, turn).some((before) => isStep(before, one))) return true;
        // For another thing that was asked for, it's no way to this one.
        if (one.outcome !== step.outcome || one.outcome !== coming[at].outcome) return false;
        if (one.action === 'open_app') return true;
        // Only a way to the next field, and that one is written.
        if (isTab(one)) return true;
        if (one.action === 'write') return did.includes(plain(one.text));
        if (!(one.action === 'click' ? OPENS.test(one.label) || findIn({ elements: [{ id: 0, ...target }] }, one.target).element : one.action === 'look' && OPENS.test(one.what))) return false;
        // Whom it opens was opened: never Dad's chat, when what was done says nothing of Dad.
        const whom = opened(one);
        return whom.length ? whom.every((word) => hasWord(did, word)) : !!one.outcome;
      };
      // Not the plan's words, but sent: its Return right after would press on an empty box all the same.
      if (at < 0) {
        /* `sent` stands */
      } else if ((app && act.app && !sameApp(app, act.app)) || !coming.slice(past, at).every(onTheWay)) sent = false;
      else if (coming[at].enter && !(action.enter && act.sent !== false)) past = waiting = at;
      else {
        past = at + 1;
        if (coming[at].enter) sent = false;
      }
    } else {
      const next = coming[past];
      const name = plain(target?.label);
      const makes = makesNew(action);
      const mine = makes ? makes === makesNew(step) || hasWord(about, 'new') : hasWord(about, name || plain(menuPath(action.path || '').at(-1)));
      if (makes) made.add(makes);
      if (act.sent && waiting >= 0) {
        past = waiting + 1;
        waiting = -1;
        continue;
      }
      if (!!next && !mine && act.sent !== false && isStep(act, next)) {
        past += 1;
        continue;
      }
      if (act.sent) sent = true;
    }
    // Sent as it was written, or right after: the plan's own Return, or Send, would press it on an empty box.
    const next = coming[past];
    if (sent && next && waiting < 0 && sendsIt({ action: next, target: { label: next.target } })) {
      past += 1;
      sent = false;
    }
  }
  return past;
}

const SEND_VERBS = String.raw`(?:(?:text|message|reply|respond|e-?mail|dm|send|post|answer|forward|rsvp|comment|tweet|share|ping)\b(?! (?:app|list|thread|window|out\b))|(?:leave|put|add|drop|write|make) (?:an?|my|the)(?: \w+)? (?:comment|reply|review|message)\b|remind (?!me\b|us\b|myself\b)|give (?!me\b|us\b)[\w’' ]{1,30}? an? heads[- ]?up\b|(?:whatsapp|slack|discord|telegram|signal|messenger|imessage) (?!(?:app|window|and|to|on|in|for|is|message|chat)\b)[\w’']+|(?:tell|ask) (?!me\b|us\b)|let (?!me\b|us\b)[\w’' ]{1,30}? know\b|write back\b|(?:say|wish|thank|invite|congratulate) (?!me\b|us\b)|(?:write|shoot|drop|give)(?: [\w’']+){0,3} an?(?: \w+)? (?:text|e-?mail|message|line)\b)`;
/** Asked to send something to someone, by the command's own verb: where a command, or another part of one, begins. */
const SENDING = new RegExp(String.raw`(?:^|[.,;:!?]|\b(?:and|then|please|jester|okay|ok|hey|now|just|quickly|(?:can|could|would|will) (?:you|we|i)|(?:want|need|like)(?: you)? to|(?:in|on|using) (?!(?:this|that|the|an?|my|your|his|her|their)\b)\w+)\b)[\s,]*${SEND_VERBS}`, 'i');
/** What was asked for, as the plan lists it: "a reply sent to Sam", "text Mom". */
const SENT = new RegExp(String.raw`^\W*(?!(?:text|message|reply|e-?mail|dm|post|comment|answer)s? (?:from|search|found|open(?:ed)?|shown|results?|in|about|app|list|thread)\b)${SEND_VERBS}|\b(?:sent|texted|e-?mailed|messaged|replied|posted|told|commented|tweeted|shared|pinged)\b`, 'i');
/** One that's only the words written: "reply to Sam drafted". */
const ONLY_WRITTEN = /\b(?:draft(?:ed)?|written|typed|composed|ready|started)\b/i;
/** Whether a part of what was asked for sends this text: by its verb, and not "drafted", unless that's the text's own word ("dinner is ready"). */
const sendsText = (outcome, text) => SENT.test(outcome) && !(String(outcome).match(new RegExp(ONLY_WRITTEN, 'gi')) || []).some((word) => !hasWord(plain(text), plain(word)));
/** Where a clause about what they want done begins: "but …", "and …", after a comma. */
const CLAUSE = String.raw`(?<=^\s*|[.,;:!?]\s*|\b(?:and|but|then|so|because|please|just)\s+(?:please\s+|just\s+)?)`;
/**
 * But only to be written, or left for them to send: "as a draft", "but don't hit send", "I'll send it myself", "let me
 * check it before it goes". Not "tell them not to send the invoice yet", nor "tell Sam I'll check it tomorrow", which
 * are the message: read as this, a message that never went was "All done." (2026-12-24, its review).
 */
const NOT_SENDING = [
  String.raw`\b(?:as|in) (?:a |my )?drafts?\b|\b(?:just|only) (?:a )?draft\b`,
  // "Draft an email to Sam and send it" is to send it; "… and text Mom I'm home" is another message (DRAFTED).
  String.raw`(?:^|[.,;:!?]|\b(?:and|then|please|jester|okay|ok|hey|now|just|(?:can|could|would|will) you|(?:want|need|like)(?: you)? to)\b)[\s,]*(?:draft|compose)\b(?!.*\b(?:and|then) (?:then |just )?(?:send|e-?mail|text|post)(?: (?:it|that|this|them|to)\b|\s*(?:[.,;!?]|$)))`,
  // About this message: "it", or nothing, after the send; or said as the command's own "but don't".
  String.raw`\b(?:don[’']?t|do not|but not|never|without|before|until)(?: (?:you|i|we|actually))*(?: (?:hit|press|click|tap|hitting|pressing|clicking))? (?:the )?send(?:ing)?(?: button)?(?: (?:it|that|this|them|anything))?(?: (?:yet|for now|until|till|before|unless|please|just yet)\b[^.!?]*)?\s*(?:[.,;!?]|$|(?=i(?: |[’'])))`,
  String.raw`${CLAUSE}i[’']?(?:ll| will| can| want to| would like to|[’']?d like to) (?:(?:hit |press )?(?:send|check|read|review|look at|look over|go over) (?:it|that|this)|(?:hit|press) send)\b`,
  String.raw`\bi[’']?(?:ll| will| can) (?:send|do) (?:it|that|this) (?:myself|on my own)\b`,
  String.raw`(?:${CLAUSE}let me|\blet me(?=[^.!?]*\b(?:before|first)\b)) (?:hit |press )?(?:send|check|read|review|see|look at|look over|go over|approve) (?:it|that|this)\b`,
  String.raw`${CLAUSE}(?:leave|keep) (?:it|that|this) (?:open|there|up|unsent|for me)\b|\b(?:leave|keep) (?:it|that|this) (?:open|unsent)\b`,
  String.raw`${CLAUSE}(?:hold (?:off|on)\b|show (?:it to )?me (?:it |that |this )?(?:first|before)\b|wait (?:for me|until i|till i)\b)`
].map((source) => new RegExp(source, 'gi'));
/** The one of them that's about a draft asked for, and no other message. */
const DRAFTED = NOT_SENDING[1];
/** Its words, contractions opened out: "I'll read it" is in "will read it tonight", as a planner puts it. */
const wordsOf = (text) =>
  sameText(String(text).replace(/[’']ll\b/gi, ' will').replace(/\b(?:don[’']?t)\b/gi, 'do not').replace(/[’'](?:m|re)\b/gi, ' am').replace(/[’']d\b/gi, ' would')).split(' ').filter(Boolean);
/** Whether a clause is the message's own words, near enough: most of them are in it. */
const itsWords = (clause, text) => {
  if (` ${sameText(text)} `.includes(` ${sameText(clause)} `)) return true;
  const [some, all] = [wordsOf(clause), new Set(wordsOf(text))];
  return some.length > 2 && some.filter((word) => all.has(word)).length >= some.length * 0.7;
};
/** Whether they said not to send it. The message's own words don't count, wherever they are in what was said. */
const heldBack = (words, waiting, ways = NOT_SENDING) =>
  words.some((said) => ways.some((one) => [...String(said).matchAll(one)].some(([found]) => !waiting.some(({ text }) => itsWords(found, text)))));
/** All they said of the task, and what was made of it. */
const saidOf = (run) => [run.goal, run.meant, ...run.said.map(({ answer }) => answer)].filter(Boolean);
/** Whether something is to be sent to someone. */
const toSend = (run, outcomes) => saidOf(run).some((one) => SENDING.test(one)) || outcomes.some((one) => SENT.test(one) && !ONLY_WRITTEN.test(one));
/**
 * A message was written where messages are sent from, for a command to send it, and nothing that may have sent it was
 * done after: "I wrote your reply to Sam" isn't it. By where it was written, too: "add a reminder to text Mom" writes in
 * Reminders, and there's nothing there to send (2026-12-24, its review: he went on to text Mom). One whose Send was
 * pressed with their OK, and that stayed in its box, was to be sent however they put it, whatever else they said.
 */
const unsent = (run, outcomes) => {
  const waiting = run.outbox.waiting().filter((one) => !one.passed);
  const said = saidOf(run);
  const sending = toSend(run, outcomes) && !heldBack(said, waiting, NOT_SENDING.filter((one) => one !== DRAFTED));
  // "Draft an email to Sam and text Mom I'm home": the draft waits for them, and Mom's text doesn't.
  const drafts = sending && heldBack(said, waiting, [DRAFTED]);
  const own = ({ text, outcome }) => outcomes.length > 1 && sendsText(outcomes[outcome - 1] || '', text);
  return waiting.filter((one) => one.tried || (sending && (!drafts || own(one))));
};
/** Keys that only get somewhere: to a field, along a list, into what's chosen. */
const MOVES = /^(?:(?:cmd|ctrl)\+(?:shift\+)?[fkl]|enter|return|tab|shift\+tab|escape|space|up|down|left|right)$/i;
const LOOKS_FOR = /\b(?:search|filter|find|look up)\b/i;
/**
 * Whether steps still to come may be left undone when the screen already shows all of it: only ways to a thing, in the
 * app in front, that show when they're done. Never one that writes, sends, copies, saves or mutes, nor one in another
 * app or in Chrome: until its review (2026-12-24) "open the lease and text Mom I found it" ended with the lease open,
 * and Mom never texted, for nothing on the screen said she hadn't been.
 */
const onlyWays = (step, queue, front) =>
  queue.every((one, at) => {
    const before = at ? queue[at - 1] : step;
    const name = `${one.label} ${one.target || ''}`;
    if (one.action === 'open_app') return sameApp(one.name, front);
    if (one.action === 'press') return MOVES.test(String(one.keys).replace(/\s/g, '').replace(/command|meta/i, 'cmd').replace(/control/i, 'ctrl'));
    if (one.action === 'write') return !DOES_MORE.test(one.label) && LOOKS_FOR.test(`${one.label} ${before.action === 'click' ? `${before.label} ${before.target || ''}` : ''}`);
    if (one.action === 'media') return one.key === 'play';
    // By what it says it does, never by what it doesn't: Shuffle, Like and Pin were ways to a list that was open already.
    if (one.action === 'click') return (OPENS.test(one.label) || PLAYS_IT.test(one.label) || LOOKS_FOR.test(name)) && !DOES_MORE.test(name);
    return one.action === 'look' && (OPENS.test(one.what) || PLAYS_IT.test(one.what)) && !DOES_MORE.test(`${one.label} ${one.what}`);
  });
const PLAYS_IT = /^\s*(?:double-?click|play|press play)\b/i;
/** What a step says it does when it's more than a way to something seen. */
const DOES_MORE = /\b(?:shuffle|repeat|like|follow|pin|mark|save|turn|switch|toggle|send|reply|post|submit|comment|text|message|e-?mail|share|copy|cop(?:y|ied)|save|download|delete|remove|mute|unmute|write|add|rename|move|buy|order|book)\b/i;
/**
 * Whether one of them is seen in its box, or 'elsewhere' (its window isn't in front), after it was gone back to: what's
 * said of it at the end goes by that, never by the model's word.
 */
const SLOW_MS = 2000;
async function stillThere(run, waiting) {
  const seen = await screenNow(run);
  if (seen.ok) run.next = seen.snapshot;
  const peek = run.host.peek ? (...asked) => run.host.peek(...asked) : null;
  for (const one of waiting) {
    // A slow page may take a few seconds to clear the box it was sent from.
    if (one.tried && seen.ok && (await whereIs(one.text, { app: seen.snapshot.app }, seen.snapshot, peek)) === 'in') {
      await run.wait(SLOW_MS);
      const again = await run.host.observe();
      if (again.ok) run.next = seen.snapshot = again.snapshot;
    }
    const screen = seen.ok ? seen.snapshot : null;
    const its = !!screen && sameApp(screen.app?.name, one.app) && one.window === whoseWindow(screen);
    // Nothing that might have sent it was done, and it's not to be seen from here: written, as far as anyone knows.
    // So is one in a window that doesn't say whose it is, with another's box showing by now.
    const where = its ? await whereIs(one.text, { app: screen.app }, screen, peek) : '';
    // One whose Send was pressed may only have been slow to leave: seen gone from here now, it isn't called unsent.
    if (where === 'in' || (!one.maybe && !(its && (one.window || (one.tried && where === 'gone'))))) return true;
  }
  return false;
}

/** The kinds of step after which the screen isn't the one the plan was made on. */
const MOVES_ON = new Set(['open_url', 'menu', 'press', 'click', 'write', 'look', 'web']);
/**
 * What a step makes a new one of, or '': "new" by key or by menu is one thing, so another way to a new document isn't
 * a second new document; a new folder or tab is known only by the same step.
 */
const makesNew = (step) => {
  if (step.action === 'press') return /^(?:cmd|ctrl|command|control)\+n$/i.test(String(step.keys).replace(/\s/g, '')) ? 'new' : /\+(?:n|t)$/i.test(String(step.keys)) ? stepKey(step) : '';
  if (step.action !== 'menu' || !/(?:^|>)\s*new\b[^>]*$/i.test(String(step.path))) return '';
  return /window|tab|folder/i.test(String(step.path)) ? stepKey(step) : 'new';
};
/** Whether two names are one app's: "Code", "Visual Studio Code". */
const sameApp = (one, other) => !!plain(one) && !!plain(other) && (plain(one).includes(plain(other)) || plain(other).includes(plain(one)));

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
      return classify(action, { screen, goal, meant: run.meant, platform }).category === 'sensitive';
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
    else if (step.action === 'web') {
      const own = insteadOfNamed(run, step);
      check = { seen: !run.web || (own && !run.retryApps.has(own)) ? 'gone' : 'look' };
      app = 'Google Chrome';
    }
    checks.push(check);
    same = false;
    if (MOVES_ON.has(step.action)) here = false;
  }
  return checks;
}

/** The words of an answer that leaves the task there. */
const LEAVE = "(?:no(?: thanks| thank you| need)?|nope|stop(?: it| there| here| now| trying)?|(?:just )?leave (?:it|that|this)(?: there| here| alone| be| for now| as it is)?|(?:it|that)[’']?s (?:fine|okay|ok|all right)|never ?mind|forget (?:it|that|about it)|cancel(?: it| that)?|don[’']?t(?: bother| worry)?(?: about it)?|i[’']?ll (?:do|handle|sort) (?:it|that|this)(?: myself| later)?|nothing|okay|ok|please|thanks|thank you)";
/** The whole of a short answer: "No, use the other window" says what to do, and is gone on with. */
const LEAVE_IT = new RegExp(`^\\W*(?!(?:okay|ok|please|thanks|thank you)\\W*$)${LEAVE}(?:[\\s,.!;—-]+(?:and )?${LEAVE})*\\W*$`, 'i');
/** Rounds of new ways with nothing more done between them, before the user is asked; and all the rounds a task may have. */
const ROUNDS = Object.freeze({ idle: 2, most: 6 });
/** A window with fewer controls than this to go on is shown to the planner as a picture too, when it can be. */
const THIN = 6;
/** How many ways may be left because the model's replies made no sense: past that it's the model, not the way. */
const GARBLED = 2;
/** What's left when something was written to be sent, and wasn't; and what's said when it still wasn't. */
const UNSENT = 'the message sent, not only written';
const IF_GONE = 'If it has gone already, finish: never send it twice.';
const NOT_SENT = 'I wrote it, but I didn’t send it.';
const WENT_ASTRAY = 'I typed the message in another box, and never saw it go, so I can’t say it was sent.';
const MAY_HAVE_GONE = 'I wrote it, and it may have gone, but I can’t see that it did: have a look before it’s sent again.';
/** What's said of a task gone on with, when every step of it had been done and nothing on screen was to be checked. */
const NOTHING_LEFT = 'I’d done every step of that already, so I did nothing more. If it didn’t work, tell me what’s missing.';
/** How often a step done by eye is looked at for having done the rest as well; and what only gets to where it's done. */
const OVERRUNS = 2;
const GETS_THERE = new Set(['open_app', 'scroll', 'scroll_to', 'wait']);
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
  const run = createRun({ ...options, effects: before.effects, written: before.written, refused: before.refused, stuck: before.stuck, ways: [...(before.answers || []), ...(Array.isArray(options.ways) ? options.ways : [])] });
  const { goal, meant, note, previous, ways, host, onStep, signal, platform, limits, now } = run;
  /** Steps that failed as things stood: no way that starts with one is tried again (checkPath). */
  run.struckSteps = new Set();
  /** Which thing asked for each send was for: the same words to the same place, for another, is a wrong place. */
  run.sentFor = new Map();
  /** Apps that wouldn't come forward the last time, to be tried once more now. */
  run.retryApps = new Set(run.stuckApps);
  /** The app a part done in Chrome took the front from (webStep). */
  run.backTo = '';
  // The time is the whole task's, however many goes it took; one asked for again still gets half of it, and its turns.
  run.startedAt -= Math.min(before.spent || 0, limits.runBudgetMs / 2);

  /** What was asked for, and the places (1, 2…) of those that are done. */
  let outcomes = before.outcomes || [];
  const finished = new Set(before.finished || []);
  /** The ways tried, and why each stopped: for a planner to go round. */
  const tried = [...(before.tried || [])];
  run.webTried = before.web || null;
  // What the part done in Chrome found is still what the rest goes by: it's done, and isn't looked for again.
  run.fromWeb = before.fromWeb || '';
  run.webHeard = before.webHeard || '';
  run.disputed = before.disputed === true;
  /** The labels of the steps done. */
  const done = [...(before.done || [])];
  /** The new documents, folders and tabs made in this go at it, and in which app. Not kept for a later go: by then the user may be anywhere. */
  const madeNew = new Map();
  /** The steps done with nothing on screen to show for it, and what each finished: taken back if the next gets stuck. */
  const unseenSteps = new Map();
  let plan = null;

  const answers = () => [...new Set([...run.chose.map((item) => `${item.about}: ${item.choice}`), ...(before.answers || [])])];
  /** Which thing asked for a message was: the one that names whom it went to, when only one does; else the step's. */
  const whichFor = (key, place) => {
    const [kind, , to] = partsOf(key);
    const names = (outcome) => kind === 'send' && !!to && hasWord(plain(outcome), to);
    if (!to || names(outcomes[place - 1])) return place;
    const its = outcomes.map((one, index) => (names(one) ? index + 1 : 0)).filter(Boolean);
    return its.length === 1 ? its[0] : place;
  };
  const close = (result) => {
    // A message left in its box isn't sent, whichever steps were done: "keep going" is for that one. Until 2026-12-24 it
    // was counted finished with them, and "keep going" said "All done." and sent nothing.
    if (!result.ok) for (const { outcome } of unsent(run, outcomes)) outcome ? finished.delete(outcome) : finished.clear();
    // Which thing asked for each was for, in its words: a later plan may count them otherwise.
    const worded = (list, place) => list.map((one) => ({ ...one, ...(outcomes[place(one) - 1] ? { for: outcomes[place(one) - 1] } : {}) }));
    const effects = worded(run.effects.list(), ({ key }) => run.sentFor.get(key));
    const written = worded(run.outbox.list(), ({ outcome }) => outcome);
    const kept = { effects, ...(written.length ? { written } : {}) };
    return {
    ...result,
    calls: run.calls,
    ...(run.pictures ? { pictures: run.pictures } : {}),
    // One that's done keeps it too, for "try again, it didn't work" (disputed); and one called off, or said no to, for
    // what it had sent by then: gone on with, it would send that again. After a no it's only that, and what they
    // answered: the rest is thought out afresh.
    ...(result.declined
      ? { resume: { why: result.say, ...kept, refused: [...run.refused], answers: answers(), spent: 0 } }
      : { resume: { why: result.say, did: result.did || [], outcomes, finished: [...finished], tried: tried.slice(-6), done: done.slice(-12), ...(run.webTried ? { web: run.webTried } : {}), ...(run.fromWeb ? { fromWeb: run.fromWeb } : {}), ...(run.webHeard ? { webHeard: run.webHeard } : {}), ...(run.stuckApps.size ? { stuck: [...run.stuckApps].map((name) => [name, [...(run.stuckFor.get(name) || [])]]) } : {}), ...(run.disputed ? { disputed: true } : {}), ...kept, refused: [...run.refused], answers: answers(), spent: now() - run.startedAt } })
    };
  };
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
    const rest = { goal, meant, platform, front: snapshot?.app?.name || '', previous, ways, note, fromWeb: tidy(run.fromWeb, 800), places: run.map?.told([goal, meant].filter(Boolean).join(' '), snapshot?.app?.name) || '', replan };
    if (!snapshot) return plannerInput(rest);
    const macNow = host.around ? await host.around(snapshot).catch(() => '') : '';
    const chars = await screenChars(run, { ...rest, macNow }, plannerPrompt(platform, { web: !!run.web }));
    // Words a planned step carries are looked for on this screen, the one the planner read (directStep).
    run.planScreen = snapshot;
    run.planAround = [macNow, rest.places].filter(Boolean).join('\n');
    run.planPictured = false;
    return plannerInput({ ...rest, macNow, screen: await screenOf(run, snapshot, { goal: [goal, meant].filter(Boolean).join(' '), chars }) });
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
    const told = await input(run.next || first.snapshot, stoodAt);
    // Words in a picture can't be looked up: what it plans to type or open is asked about by that (plan.js borrowed).
    run.planPictured = !!picture;
    const asked = await askPlanner(run, told, { picture, again: true });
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
  /** A new plan couldn't be had, and what's left was worked from the screen instead, once: why it was needed. */
  let unplanned = '';
  let garbled = 0;
  /** The last step that passed with nothing on screen to show for it. */
  let unconfirmed = '';
  /** What the model said of the last step, which it saw through. */
  let closing = '';
  /** Its last step showed nothing, and the check of it couldn't be made: said, never a plain "Done". */
  let unsure = false;
  /** How often the screen was looked at for the whole of it, after a step that went further than its part. */
  let overruns = 0;
  /** Steps worked out by eye in this go. */
  let byEyes = 0;
  /** A message written and not sent has been gone back to. */
  let sentBack = false;
  /** What a check found missing, on which screen, with how much done by then. */
  let doubted = null;
  /**
   * The last words the plan was to send for each thing asked for, when they went into a search box or a To field
   * instead, and how many had been sent by then: none more, and that one never went.
   */
  const astray = new Map();

  /** The messages sent so far, or that may have been: Return in a search was asked about too, and is none. */
  const messagesGone = () => run.effects.list().map(({ key }) => key).filter((key) => partsOf(key)[0] === 'send');
  /**
   * Whether a step's words were a message: the command sends one, this is the part that does, and it isn't a search by
   * its own name, nor is that part's message gone. "Text Mom I'm home and look up pizza near me" asked to send Mom
   * “pizza near me” (2026-12-24, its last review).
   */
  const toBeSent = (step) => {
    const outcome = outcomes[step.outcome - 1] || '';
    if (LOOKS_FOR.test(step.label) || browserApp(run.next?.app?.name) || heldBack(saidOf(run), [])) return false;
    if (outcome ? !sendsText(outcome, step.text) : outcomes.length) return false;
    return saidOf(run).some((one) => SENDING.test(one)) && !messagesGone().some((key) => run.sentFor.get(key) === (step.outcome || 0));
  };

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
  /**
   * The steps of a way that are still to do: all but those for something finished, and a second new document. The rest
   * is done again however often it was done before: a page may have been left, a key gone to another window. What was
   * sent or bought is never sent twice whatever is here (loop.js perform).
   */
  const stillToDo = (steps, front) => {
    const over = (step) => !!step.outcome && finished.has(step.outcome);
    let app = front || '';
    return steps.filter((step, index) => {
      if (step.action === 'open_app') {
        app = step.name;
        if (!over(step)) return true;
        // Open already, but what comes next is done in it: it has to be in front.
        const rest = steps.slice(index + 1);
        const next = rest.findIndex(({ action }) => action === 'open_app');
        return (next < 0 ? rest : rest.slice(0, next)).some((after) => !over(after));
      }
      if (step.action === 'open_url') app = '';
      const thing = makesNew(step);
      return !over(step) && !(thing && madeNew.has(thing) && sameApp(madeNew.get(thing), app));
    });
  };
  /**
   * The best of the ways left, scored on the screen as it is now; its steps become the queue. False when there's none.
   */
  const choose = async (snapshot) => {
    const left = paths.map((path) => ({ ...path, steps: stillToDo(path.steps, snapshot?.app?.name) })).filter((path) => path.steps.length);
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
  /**
   * A plan taken up: its ways, each known by its steps, those that are the same as one already tried left out. What was
   * asked for is the first list, and stays so: a later plan that lists only what it's about to do, or words it
   * another way, is read by it. Until its review (2026-12-24) the later list took its place, and "open Notes, Mail and
   * Calendar" was done with Calendar never opened.
   */
  const take = (fresh) => {
    plan = fresh;
    if (!outcomes.length) {
      outcomes = fresh.outcomes || [];
      // Numbers of no list, or of one that's gone, finish nothing.
      finished.clear();
      if (!outcomes.length) for (const path of fresh.paths) for (const step of path.steps) delete step.outcome;
    }
    else if (fresh.outcomes?.length || !fresh.reactive) {
      const places = placesOf(fresh.outcomes, outcomes, (place) => !finished.has(place));
      for (const path of fresh.paths) {
        for (const step of path.steps) {
          const place = places[step.outcome - 1] || 0;
          if (place) step.outcome = place;
          else delete step.outcome;
        }
        if (path.covers) path.covers = [...new Set(path.steps.map((step) => step.outcome).filter(Boolean))];
      }
    }
    if (fresh.doneWhen?.length) run.doneWhen = fresh.doneWhen;
    paths = fresh.paths.map((path) => ({ ...path, key: JSON.stringify(path.steps.map(stepKey)) }));
  };
  take(plan);
  // What an earlier go sent or wrote is for the same thing now. With none that's plainly the one, none is guessed.
  const placeFor = (one) => (one.for ? placesOf([one.for], outcomes, () => false)[0] || 0 : 0);
  for (const one of before.effects || []) if (one?.key) run.sentFor.set(one.key, placeFor(one));
  run.outbox.recount(placeFor);
  if (plan.blocked && !paths.length) return close(run.end(false, plan.blocked));
  if (!(await choose(run.next || first.snapshot))) {
    // Nothing it planned can be done here (an app not installed): the ways are asked for again, told so.
    const [none] = paths;
    queue = none ? stillToDo(none.steps) : reactivePlan().paths[0].steps;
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
    const soFar = done.map((label) => (unseenSteps.has(label) ? `${label} (nothing showed for it)` : label));
    for (const place of unseenSteps.values()) finished.delete(place);
    // Once: what a later way then finishes isn't taken back for them.
    unseenSteps.clear();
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
    // No plan was ever made of it, or none could be: the replies are what's wrong, not the way.
    if (why === 'invalid') garbled += 1;
    if (plan.reactive && (!planned || why === 'invalid')) return { result: stopped(say) };
    if (garbled > GARBLED) return { result: stopped(say) };
    run.invalid = run.invalidTotal = 0;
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
    const told = await input(run.next || front, report);
    run.planPictured = !!picture;
    const reply = await askPlanner(run, told, { again: true, picture });
    // The model not answering now isn't why the step failed: that's what's said.
    if (reply.stop) return { result: reply.stop.cancelled ? close(reply.stop) : stopped(say) };
    if (signal?.aborted) return { result: cancelled() };
    if (!reply.plan) {
      // Cut off, or no plan: what's left is worked from the screen, as when the first one can't be used.
      if (unplanned) return { result: stopped(say) };
      unplanned = say;
      reply.plan = reactivePlan();
    }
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
      const before = run.trace.length;
      let byEye = step.action === 'look';

      let outcome = step.action === 'look' ? await eyesOn(run, { what: step.what, until: step.until, info, maxCalls: stepCalls }) : step.action === 'web' ? await webStep(run, step) : await directStep(run, step, queue.slice(1));
      // A control the plan named, that the screen didn't settle: found by the model's eyes instead, as before click steps.
      if (outcome.eyes) byEye = true;
      if (outcome.eyes) outcome = await eyesOn(run, { what: outcome.eyes, info, maxCalls: stepCalls });
      // A step that failed is the model's, told why, unless it's an app that isn't there, or another way is waiting.
      if (outcome.failed && outcome.failed.why !== 'app_missing') {
        const { why, detail } = outcome.failed;
        byEye = true;
        const told = { action: step.label, ok: false, detail: tidy(detail, 240) };
        const taken = await eyesOn(run, { what: step.label, text: step.action === 'write' ? step.text : '', enter: step.enter === true, told, info, maxCalls: stepCalls });
        // Open after all, only late: it's the one the next keys are for.
        if (taken.passed && step.action === 'open_app') run.expectApp = run.opened = step.name;
        outcome = taken.stuck ? { stuck: { ...taken.stuck, why: STUCK_WHYS.includes(taken.stuck.why) && taken.stuck.why !== 'gave_up' ? why : taken.stuck.why, hint: taken.stuck.hint || detail } } : taken;
      } else if (outcome.failed) {
        outcome = { stuck: { why: outcome.failed.why, say: outcome.failed.detail, hint: outcome.failed.detail } };
      }
      if (byEye) byEyes += 1;
      for (const { key } of run.effects.list()) if (!run.sentFor.has(key)) run.sentFor.set(key, whichFor(key, step.outcome || 0));
      run.outbox.forOutcome(step.outcome || 0);
      // What an app that wouldn't come forward was to do, up to the next one's: not done on its website instead.
      for (const app of run.stuckApps) {
        if (run.stuckFor.has(app)) continue;
        const rest = queue.slice(1);
        const next = rest.findIndex(({ action }) => action === 'open_app');
        // What the same plan was to do on websites anyway was never the app's.
        const online = new Set(rest.filter(({ action }) => action === 'web').map(({ outcome: place }) => place));
        run.stuckFor.set(app, new Set([step, ...(next < 0 ? rest : rest.slice(0, next))].map(({ outcome: place }) => place).filter((place) => place && !online.has(place))));
      }
      if (outcome.stop) return close(outcome.stop);

      if (outcome.passed) {
        // A look for what was missing isn't a thing done: "the message sent" was listed of one that never was.
        if (!step.places && (!outcome.before || !done.includes(step.label))) done.push(step.label);
        // ⌘N that showed nothing may have made nothing: File › New is still a way then.
        if (makesNew(step) && !outcome.unconfirmed) madeNew.set(makesNew(step), run.expectApp || run.next?.app?.name || '');
        queue = queue.slice(1);
        const acts = byEye ? run.trace.slice(before) : [];
        for (const { action, app, changed } of acts) if (makesNew(action) && changed !== false) madeNew.set(makesNew(action), app);
        const also = queue.slice(0, aheadOf(acts, step, queue));
        if (also.length) {
          queue = queue.slice(also.length);
          onStep({ phase: 'ahead', labels: also.map(({ label }) => label) });
          done.push(...also.map(({ label }) => label));
        }
        // Given one step, the model may go on and do the lot: the rest of the plan would do it again, another
        // way. "Open Spotify" ended with the right playlist playing, and the plan's search then played another over it
        // (path-check, 2026-12-24). What the plan said would show is looked for now, as it is at the end.
        const further = acts.filter(({ action, changed }) => changed !== false && !GETS_THERE.has(action.action)).length;
        const front = run.expectApp || run.next?.app?.name;
        if (byEye && queue.length && run.doneWhen.length && overruns < OVERRUNS && further > (step.action === 'look' ? 1 : 0) && !toSend(run, outcomes) && onlyWays(step, queue, front)) {
          overruns += 1;
          // Each thing the steps left are for must be there to see, not only what the plan thought to list.
          const now = await shortOf(run, [...new Set(queue.map(({ outcome: place }) => place).filter(Boolean))].map((place) => outcomes[place - 1]).filter(Boolean), { strict: true });
          if (signal?.aborted) return cancelled();
          if (now.checked && !now.missing.length && !unsent(run, outcomes).length) {
            onStep({ phase: 'ahead', labels: queue.map(({ label }) => label) });
            for (const { outcome: place } of queue) if (place) finished.add(place);
            queue = [];
          }
        }
        // A step after it for the same thing: it was a name, or a search, on the way there.
        astray.delete(step.outcome || 0);
        if (step.action === 'write' && step.enter && run.typedIn && notTheMessage(run.typedIn) && !run.trace.slice(before).some(({ sent }) => sent) && toBeSent(step)) astray.set(step.outcome || 0, { text: step.text, sends: messagesGone().length });
        // The last step for something asked for: it's done, whichever way the rest goes.
        for (const { outcome: place } of [step, ...also]) if (place && !queue.some((next) => next.outcome === place)) finished.add(place);
        for (const place of step.places || []) finished.add(place);
        if (outcome.unconfirmed) unseenSteps.set(step.label, step.outcome);
        // Shown now, whatever a step before it for the same thing showed.
        else if (step.outcome) for (const [label, place] of unseenSteps) if (place === step.outcome) unseenSteps.delete(label);
        closing = outcome.say || '';
        if (outcome.unconfirmed) unconfirmed = step.label;
        else if (!unseenSteps.has(unconfirmed)) unconfirmed = '';
        continue;
      }

      if (!STUCK_WHYS.includes(outcome.stuck.why)) return stopped(outcome.stuck.why === 'model' && unplanned ? unplanned : outcome.stuck.say);
      if (signal?.aborted) return cancelled();
      const next = await recover(step, outcome.stuck);
      if (next.result) return next.result;
    }

    if (signal?.aborted) return cancelled();
    // What the plan said would show, looked for, with anything asked for that no step is known to have done: what isn't
    // there is the next step, not a "Done".
    const open = outcomes.map((_, place) => place + 1).filter((place) => !finished.has(place));
    const { missing, untold } = await shortOf(run, open.map((place) => outcomes[place - 1]));
    if (signal?.aborted) return cancelled();
    if (run.next) await run.outbox.stillHere(run.next, run.host.peek && ((...asked) => run.host.peek(...asked)));
    const waits = unsent(run, outcomes);
    // Gone back to once, and still in its box: that's what's said, whatever the model said of it.
    if (waits.length && sentBack) return (await stillThere(run, waits)) ? stopped(NOT_SENT) : close(run.end(true, MAY_HAVE_GONE, { unconfirmed: true }));
    if (waits.length) missing.push(UNSENT);
    // Typed in the wrong box, and nothing sent for it since: "All done." was said, and Mom had heard nothing (its review).
    const strays = [...astray].filter(([, { sends }]) => messagesGone().length <= sends);
    if (strays.length && sentBack) {
      for (const [place] of strays) place ? finished.delete(place) : finished.clear();
      return stopped(WENT_ASTRAY);
    }
    if (!waits.length && strays.length) missing.push(`“${tidy(strays.at(-1)[1].text, 80)}” sent as a message: it was typed in another box`);
    sentBack ||= waits.length > 0 || strays.length > 0;
    // Not one of these was seen to be done, and it couldn't be checked: they're gone and looked at.
    const left = missing.length ? missing : untold ? open.map((place) => outcomes[place - 1]) : [];
    // Missing a moment ago, nothing done since, and there now on the very same screen: one of the two looks was wrong,
    // and which isn't known. "Playing your Relax list" was said of someone else's (path-check, 2026-12-24).
    if (!left.length && doubted && doubted.steps === run.trace.length && run.next && !screenChanges(doubted.screen, run.next).changed) {
      run.unconfirmed = true;
      return close(run.end(true, `${UNSURE_DONE} What I can’t be sure of: ${doubted.left.join('; ')}.`, { unconfirmed: true }));
    }
    if (!left.length) {
      for (const place of open) finished.add(place);
      unsure = untold && (showedNothing(run) || (!!unconfirmed && unconfirmed === done.at(-1)));
      break;
    }
    if (waits.length && run.calls >= limits.maxModelCalls) return stopped(NOT_SENT);
    if (!waits.length && (run.shortfalls >= SHORTFALLS || run.calls >= limits.maxModelCalls)) {
      run.unconfirmed = true;
      return close(run.end(true, `${UNSURE_DONE} What I can’t see: ${left.join('; ')}.`, { unconfirmed: true }));
    }
    run.shortfalls += 1;
    doubted = missing.length && !waits.length && run.next ? { left, steps: run.trace.length, screen: run.next } : null;
    // What these come under isn't finished after all, or no other way to it would be tried; which that is can't always
    // be told, and then none of it is.
    const back = placesOf(left, outcomes, () => false).filter(Boolean);
    const places = back.length === left.length ? back : outcomes.map((_, place) => place + 1);
    for (const place of places) finished.delete(place);
    const what = tidy(`The screen doesn’t show this yet: ${left.join('; ')}. Look at how it is now, and do what’s left for it. ${waits.length ? IF_GONE : 'If it is so already, finish.'}`, 300);
    queue = [{ label: tidy(left[0], PLAN_LIMITS.label), action: 'look', what, places }];
    unconfirmed = '';
  }

  // Gone on with, and there was nothing left to do that anyone could see: that's what's said, not "All done.".
  if (resume && !run.actions && !byEyes && !(run.doneWhen.length && !unsure)) {
    run.unconfirmed = true;
    return close(run.end(true, NOTHING_LEFT, { unconfirmed: true }));
  }
  if (unsure) {
    run.unconfirmed = true;
    return close(run.end(true, unsureSay(closing || plan.say), { unconfirmed: true }));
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
  const { done = [], tried = [], effects = [], written = [], refused = [], answers = [], stuck = [] } = resume || {};
  return {
    why: 'The user says it didn’t work. Look at how things are now before doing any of it again.',
    tried: [...tried, tidy(`${done.join(', ') || 'the last way'} (I said it was done, and the user says it didn’t work)`, 240)].slice(-6),
    effects: effects.map((one) => ({ ...one, state: 'uncertain' })),
    disputed: true,
    ...(written.length ? { written } : {}),
    refused, answers, stuck, spent: 0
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
