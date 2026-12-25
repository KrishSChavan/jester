/**
 * Jester Desktop's assistant (phase 6): what the voice matcher can't do, given
 * to an AI model that plans it, for the app to carry out (agent/executor.js),
 * and works the front app through its controls where it takes eyes (agent/loop.js).
 *
 * The models are the user's own, saved through the extension's credentials.js
 * (their keys sealed on disk, never shown to a page) and paced through its
 * model pool, as in Chrome. A sensitive step waits for the user: a 👍, a
 * click on the pill, or a spoken "yes" — their choice, 2026-10-21.
 */

import { approvalAnswer } from '../../../jester-extension/src/background/browser-intent.js';
import { actingLock, WAITING_LINE, YOURS_FIRST } from './acting-lock.js';
import { ARM_MS, begunAt, createPoseWatch, spokenMs, tooSoon } from './answer-timing.js';
import { MSG } from '../../../jester-extension/src/common/constants.js';
import { clearConnection, connectionSummary, saveConnection, setConnectionUses } from '../../../jester-extension/src/common/credentials.js';
import { taskCaption } from './agent/actions.js';
import { runPlannedAgent } from './agent/executor.js';
import { runGuide } from './agent/loop.js';
import { createDesktopHost } from './agent/host.js';
import { planSummary, stepLine } from './agent/plan.js';
import { replaySteps } from './agent/replay.js';
import { createStepClock, took } from './agent/step-clock.js';
import { post } from './chrome-bridge.js';
import { COMPOSE_IDLE_MS, REVIEW_FIRST } from './compose.js';
import { LOCAL_KEEP_ALIVE } from './conversation.js';
import { createModelJob } from './model-jobs.js';
import { researchWeb, signedInAsked } from '../../../jester-extension/src/background/web-research.js';
import { decideSearchRoute, missingSearchTarget, searchRequestIntent } from '../../../jester-extension/src/background/search-routing.js';

/** A question nobody answers is a no. */
const APPROVAL_MS = 60000;
/** The last few commands and how they ended: context for "that" or "again". */
const REMEMBERED = 3;
/**
 * "Stop", said any of the ways people say it when a task goes wrong: "stop stop", "please stop", "stop, please",
 * "cancel that", "abort", "no, wait, stop". The whole sentence only: "stop the music" and "bus stop" aren't it.
 * Heard only with a task at work or a question waiting, so "cancel that" and "forget that" are a stop here. The
 * conversation's STOP leaves those out: with nothing running they take back what was just done (a reminder set,
 * a thing remembered), and a hush there would leave it done.
 */
const STOP = /^\W*(?:(?:please|ok(?:ay)?|hey|jester|no|oh|wait|just|now|so)\W+)*(?:stop(?: (?:it|that|now|everything))?|cancel(?: (?:it|that|this|everything))?|abort|halt|never ?mind(?: that)?|forget (?:it|that)|that['’]?s enough)(?:\W+(?:stop(?: (?:it|that|now))?|cancel(?: (?:it|that))?|abort|halt))*(?:\W+(?:please|now|jester|then|already|right now))*\W*$/i;
const WAITING = 'Waiting for your OK';
/** A question with an answer of the user's own: which profile, which of two people. */
const WAITING_ANSWER = 'Waiting for your answer';
/** A yes that began before the question had been up half a second (answer-timing.js): not taken. */
const TOO_SOON = 'That was too quick. Answer again';
/** A 👍 still up from before the question (the volume's, say): not taken until it's made again. */
const THUMB_HELD = 'Put your hand down, then 👍 again';
/** A yes aloud or a 👍 for an email that's been changed or has waited isn't taken (compose.js voiceMayApprove): the pill says what to do. */
const REVIEW_PILL = REVIEW_FIRST.replace(/\.$/, '');
/** The most ways to answer a question that are offered: more can't be taken in by ear. */
export const MOST_OPTIONS = 4;
const PLANNING = 'Planning…';
const REPLANNING = 'Changing the plan…';
const SWITCHING = 'Trying another way…';
/**
 * How long a plan of a few steps stays on the pill, to be read. Until 2026-12-15 the task itself waited this long
 * before its first step; now the pill's next line waits instead, and the first step is under way while it's read
 * (after OpenAI's Skydive, which starts on a task while it's still being described).
 */
export const PLAN_HOLD_MS = 700;
const REPLAYING = 'Doing it the way that worked before';
/** A replay's answer: what the model said the first time described that time's screen, not this one's. */
const REPLAYED = 'Done, the way it worked before.';
const STOPPING = 'Stopping…';
/** How long a new task waits for one it cancelled to stop acting. */
const STOP_MS = 3000;
/** What a task's work comes to when it was stopped while it waited its turn at the pointer and keys. */
const UNTURNED = Symbol('unturned');
const yielded = () => Object.assign(new Error(YOURS_FIRST), { code: 'yours' });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const plainWords = (text) => String(text ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
/** Where an option came, as it's said: "the second one" is the second, its "one" no number. */
const ORDINALS = [/\b(?:first|1st|former|top|(?:number|option) (?:one|1))\b|^(?:one|1)$/, /\b(?:second|2nd|latter|(?:number|option) (?:two|2))\b|^(?:two|2)$/, /\b(?:third|3rd|(?:number|option) (?:three|3))\b|^(?:three|3)$/, /\b(?:fourth|4th|(?:number|option) (?:four|4))\b|^(?:four|4)$/];

/**
 * Which of the options an answer chose, as that option's own words; or the answer as it was said, when it's none of
 * them ("neither, use my work one"). An option is chosen by saying it, most of it ("Krish" for "Krish Chavan"), or
 * where it came ("the first one", "the last"): by one only, so "Chavan", which two of them have, chooses neither.
 * @param {string} answer  what the user said, typed or clicked
 * @param {string[]} options
 */
export function chosen(answer, options = []) {
  const said = plainWords(answer);
  if (!said || !options.length) return String(answer ?? '').trim();
  const plain = options.map(plainWords);
  const exact = plain.indexOf(said);
  if (exact >= 0) return options[exact];
  const words = new Set(said.split(' '));
  // Every word of the option said, or every word said one of the option's: "the Krish one", "Krish".
  const telling = (text) => text.split(' ').filter((word) => word.length > 1 && !['the', 'one', 'my', 'that', 'this', 'use', 'please', 'profile', 'account', 'option'].includes(word));
  const fits = plain.map((option) => {
    const theirs = telling(option);
    const mine = telling(said);
    return theirs.length > 0 && (theirs.every((word) => words.has(word)) || (mine.length > 0 && mine.every((word) => theirs.includes(word))));
  });
  if (fits.filter(Boolean).length === 1) return options[fits.indexOf(true)];
  if (!fits.some(Boolean)) {
    const last = /\blast\b/.test(said) ? options.length - 1 : -1;
    const where = said.replace(/^(?:use |pick |choose |go with |i(?: would|'d) (?:like|say) )?(?:the )?/, '').replace(/ (?:one|option|please)$/g, '').trim();
    const placed = last >= 0 ? last : ORDINALS.slice(0, options.length).findIndex((ordinal) => ordinal.test(where));
    if (placed >= 0 && said.split(' ').length <= 5) return options[placed];
  }
  return String(answer ?? '').trim();
}

/**
 * @param {object} deps
 * @param {{call: Function}} deps.driver
 * @param {(name:string) => Promise<{ok:boolean, text:string}>} deps.openApp
 * @param {(app:{pid:number, name?:string, bundleId?:string}) => Promise<unknown>} deps.activate  brings a running app back to the front
 * @param {(url:string) => Promise<unknown>} deps.openUrl
 * @param {Function} deps.dispatch
 * @param {(request:object) => Promise<{ok:boolean, text:string}>} [deps.place]  moves a window (voice-runner.js's)
 * @param {(label:string) => void} deps.listen  opens the mic for a spoken answer to this question
 * @param {{show:(question:string) => void, hide:() => void}} deps.prompt  the question's window, with Allow and Don't
 * @param {number} [deps.exclude]  Jester's own process, whose windows the assistant never works in
 * @param {(task:Function) => Promise} [deps.quietly]  with the overlays hidden, as screen reading needs
 * @param {object} [deps.marks]  what's drawn on screen of where a task acts (overlay.js marks): a ripple on each click,
 *   an outline on what a question is about, and show mode's points (agent/host.js)
 * @param {(busy:boolean) => void} [deps.onBusy]  a task began, or the last one ended
 * @param {(chose:{about:string, choice:string}) => void} [deps.onChose]  the user answered a question a task of his
 *   asked them, which said what it was about: called as they answer, for ways.js to keep (a `run` may be given its own)
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {boolean} [deps.logScreens]  log the screen the model is shown each step: your own
 *   content, so only for debugging (JESTER_LOG_SCREENS)
 * @param {string} [deps.platform]
 * @param {() => Promise<{model:string, uses:string[], vision?:boolean}>} [deps.localModel]  this computer's model, what it may do,
 *   and whether it reads pictures (model-jobs.js)
 * @param {Function} [deps.picture]  a picture of the window read, its controls numbered (window-shot.js), for when
 *   the window's words aren't enough
 * @param {{hiding:boolean, scrub:(text:string) => string, claim:Function}} [deps.codes]  verification codes that came by
 *   text (messages/codes.js, through main.js): kept out of every read and picture, and typed by enter_code
 * @param {() => boolean} [deps.behind]  whether an app that isn't in front may be clicked and typed into where it is
 *   (host.js): the user's switch
 * @param {{paidFirst?:Function, onFailed?:Function, onUsed?:Function}} [deps.modelHooks]  model-jobs.js's: the order
 *   the saved models are tried in, one that failed and who covers for it, and what a reply cost
 * @param {ReturnType<import('./acting-lock.js').createActingLock>} [deps.lock]  the one turn at the pointer and keys,
 *   which every task of his waits for (acting-lock.js)
 * @param {number} [deps.armMs]  how long a question is up before a yes to it counts (answer-timing.js)
 * @param {() => number} [deps.now]
 */
export function createAssistant({ driver, openApp, appState = null, activate, openUrl, dispatch, place, listen, prompt, exclude, quietly, picture = null, codes = null, marks = null, behind = () => true, features = () => [], eyes = null, displayOf = () => null, onChose = () => undefined, allowed = null, onBusy = () => undefined, log = () => undefined, logScreens = false, platform = process.platform, localModel = async () => ({ model: '', uses: [] }), modelHooks = {}, web = null, webReady = () => !!web, chrome = null, appMap = null, onVoice = null, onResearch = () => undefined, lock = actingLock, armMs = ARM_MS, now = Date.now }) {
  const host = createDesktopHost({ driver, openApp, appState, activate, openUrl, dispatch, place, picture, codes, marks, quietly, exclude, platform, behind, features, eyes, displayOf });
  /** The models set for actions in Settings, and this computer's for when they can't. */
  const model = createModelJob({
    job: 'act',
    local: localModel,
    keepAlive: LOCAL_KEEP_ALIVE,
    log,
    ...modelHooks,
    onSelected: ({ provider, model: id }) => log('assistant model:', provider, id),
    onLimited: ({ provider, model: id, readyAt }) => log('assistant model limited:', provider, id, 'until', new Date(readyAt).toLocaleTimeString()),
    onPacing: ({ waitMs }) => working(`Waiting ${Math.ceil(waitMs / 1000)} s for the model’s per-minute limit`)
  });
  let current = null;
  let approval = null;
  let previous = [];
  /** Each question's own id: an answer to one is never taken for another. */
  let questions = 0;
  /** Each pose the camera fired, and when its hold began: a 👍 held from before a question doesn't answer it. */
  const poses = createPoseWatch();
  /** Screen text (what a control says, what a field holds, a menu's titles) goes in the log only when asked for. */
  const private_ = (text) => (logScreens ? text : String(text).replace(/“[^”]*”/g, '“…”').replace(/there is: .*$/, 'there is: …'));

  /** Tasks begin one at a time, each stopping whatever is current when its turn comes. */
  let starting = Promise.resolve();

  /**
   * A task begun: the one before it stopped, and given a moment to finish its step, so two never act at once. But
   * not by another app or Hermes (begun with the turn as theirs, acting-lock.js `outside`): a task of the user's own
   * is never stopped for theirs. Theirs is given up instead (rejects, code 'yours'; beginOr), and the turn with it,
   * for the user's, which waits ahead of anyone else's.
   */
  function begin(caption, { kind = 'task' } = {}) {
    // Whose it is, known now: inside the `then` below, it'd be whoever's begin came before.
    const outsider = lock.outside;
    const turn = starting.then(async () => {
      const before = current;
      // One of theirs already stopping (by Stop) is let finish, as any task is.
      if (outsider && before?.byUser && !before.controller.signal.aborted) {
        log('assistant: another app’s task given up: one of yours was there first');
        throw yielded();
      }
      before?.controller.abort();
      if (before) await Promise.race([before.done, pause(STOP_MS)]);
      let finished;
      const task = { controller: new AbortController(), caption, kind, step: '', byUser: !outsider, done: new Promise((resolve) => (finished = resolve)) };
      task.finish = finished;
      current = task;
      onBusy(true, { kind });
      return task;
    });
    starting = turn.catch(() => undefined);
    return turn;
  }
  /** begin's task, or null when it was given up for one of the user's own (begin). */
  async function beginOr(caption, options) {
    try {
      return await begin(caption, options);
    } catch (error) {
      if (error?.code === 'yours') return null;
      throw error;
    }
  }
  /**
   * A task over: how it went goes with it (`ok`, set by what ran it; `stopped`, called off by Stop or by the next
   * task), so the card of it on his phone says "Done", "Didn't work" or "Stopped" as it was, not "Done" whatever
   * happened (main.js assistantWork).
   */
  const end = (task) => {
    // A pill line held back while its plan was read (run) is of a task that's over.
    task.unhold?.();
    task.finish();
    if (current !== task) return;
    current = null;
    host.rest();
    Promise.resolve(appMap?.save()).catch((err) => log('app map: not saved:', err?.message));
    onBusy(false, { kind: task.kind, ok: task.ok === true, stopped: task.controller.signal.aborted });
  };

  function show(voice) {
    if (onVoice) return onVoice(voice, { kind: current?.kind || 'task' });
    post({ type: MSG.VOICE, voice: { position: 'bottom-center', ...voice } });
  }

  /** The pill at work: the task in a few words, and the step it's on. */
  function working(step = '') {
    if (current) current.step = step;
    show({ phase: 'thinking', task: current?.caption || '', step });
  }

  /**
   * A task's work, done with the turn at the pointer and keys (acting-lock.js): behind anything else at work there
   * (another app's use_computer, Hermes, a spoken command's clicks), with the pill saying so meanwhile. UNTURNED
   * when it was stopped before its turn came. The turn's given up as the work ends, however it ends.
   */
  async function acting(task, who, work, { hands = true } = {}) {
    try {
      return await lock.run(who, work, {
        signal: task.controller.signal,
        // Only pointing things out ("how do I…?"): the computer is still theirs, and no border says otherwise (glow.js).
        hands,
        // The user's own: ahead of another app's or Hermes's waiting (acting-lock.js).
        first: task.byUser === true,
        onWait: () => {
          if (current === task) working(WAITING_LINE);
        }
      });
    } catch (error) {
      if (error?.name === 'AbortError' && task.controller.signal.aborted) return UNTURNED;
      throw error;
    }
  }

  /**
   * Waits for the user's answer on one step. A yes or a no, for leave to do something. Or, `open` (and whenever
   * there are `options`), an answer in their own words to a question only they can settle: which profile, which of
   * two people, which app (the user, 2026-11-21: "you see two accounts: stop the task and ask what I would want you
   * to do"). What was answered is never logged: it may be a name.
   * @param {{options?:string[], open?:boolean, compose?:string, idleMs?:number, quiet?:boolean, voiceOk?:() => boolean}} [more]  compose: the id of the
   *   email draft (compose.js) this question is about, which its page edits meanwhile: the question isn't timed out while
   *   they do, but after `idleMs` with none (touch); and its words are kept out of the log, as `quiet` (an email's words
   *   asked about as a sentence) keeps them. `voiceOk`: whether a yes said aloud or made with 👍 may approve it now
   *   (compose.js voiceMayApprove); a click, a typed yes and the box's Send always may. `kind` 'text': a text's
   *   (messages/index.js), said with it wherever it's shown, so a lock screen that hides its words gives it no Yes.
   *   `silence`: what a yes-or-no question nobody answered comes to: false, or null for a task that waits for them
   *   and can be gone on with (agent/loop.js perform)
   * @returns {Promise<boolean|string|null>} yes or no; or, to an open question, the option chosen or their own words,
   *   null when it went unanswered or was called off
   */
  function ask(label, signal, { options = [], open = false, compose = '', idleMs = 0, quiet = false, voiceOk = null, kind = '', silence = false, keep = null } = {}) {
    const choices = (Array.isArray(options) ? options : []).map((option) => String(option ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean).slice(0, MOST_OPTIONS);
    const which = open === true || choices.length > 0;
    const none = which ? null : silence;
    // Its task was stopped before it could ask: nothing is asked. A listener for "abort" on a signal that has
    // already aborted never runs, so until 2026-12-11 the question of a task stopped between steps went up after
    // the Stop, stayed a minute, and took the next thing said for its answer: that command was never run.
    if (signal?.aborted) return Promise.resolve(none);
    // Allowed before, and kept as such (common/allowed.js): not asked again.
    if (keep && !which && allowed?.has(keep)) {
      log('assistant approval:', label, 'allowed before');
      return Promise.resolve(true);
    }
    // One question at a time: one still waiting is over, unanswered, when another is asked. Left as it was, its
    // task waited for good on an answer that could no longer be given.
    approval?.settle(approval.open ? null : false, false);
    // Its own id, and when it was put up: an answer carries the one, and a yes is too soon before the other's half a second.
    const id = `q${now().toString(36)}-${(questions += 1).toString(36)}`;
    // An email being edited waits for as long as it's being worked on: a minute with nobody touching it is a no for
    // everything else, five for this.
    const idle = idleMs > 0 ? idleMs : APPROVAL_MS;
    // What goes with the question each time it's shown: the email it's about, or that it's a text's.
    const draft = { ...(typeof compose === 'string' && compose ? { compose } : {}), ...(kind === 'text' ? { kind: 'text' } : {}) };
    return new Promise((resolve) => {
      // `given`: answered by the user (a click, a gesture, a word), not timed out or called off.
      const settle = (answer, given = true) => {
        if (approval?.resolve !== resolve) return;
        clearTimeout(approval.timer);
        approval = null;
        const value = which ? (typeof answer === 'string' && answer.trim() ? chosen(answer, choices) : null) : given ? answer === true : none;
        // What they answered, for the question's card (main.js askingPrompt): nothing when no one did.
        prompt.hide(given ? value : undefined);
        if (keep && given && value === true) allowed?.add(keep);
        // An email's own words (who, what about) stay out of the log.
        log('assistant approval:', draft.compose ? 'an email' : quiet ? 'a private question' : label, which ? (value ? 'answered' : 'left unanswered') : value ? 'allowed' : value === null ? 'left unanswered' : 'refused');
        working(value && !which ? label : '');
        resolve(value);
      };
      const mine = { id, askedAt: now(), resolve, label, settle, choices, open: which, ...draft, ...(draft.compose && typeof voiceOk === 'function' ? { voiceOk } : {}), timer: null, rearm: () => undefined };
      const wait = () => setTimeout(() => settle(none, false), idle);
      mine.timer = wait();
      // Each accepted edit of an email starts its wait over (touch).
      mine.rearm = () => {
        clearTimeout(mine.timer);
        mine.timer = wait();
      };
      approval = mine;
      signal?.addEventListener('abort', () => settle(none, false), { once: true });
      // The question in its own window (clickable); the pill listens for a spoken answer. Its id goes with it, for
      // whatever answers it (the window's buttons, the server's conversation) to send back.
      prompt.show(`${label}?`, { options: choices, open: which, ...draft }, { id });
      working(which ? WAITING_ANSWER : WAITING);
      listen(label, { options: choices, open: which, ...draft }, { id });
    });
  }

  /**
   * An answer to the question waiting, given any way: taken, or (false) not. One that names another question (`id`)
   * is never taken: a late Allow from a card of one that's over doesn't answer the next. A yes (or, to a question
   * they answer in their own words, an answer) counts only once the question's been up `armMs` (answer-timing.js),
   * from when it began: `startedAt`, or when it came (`at`) less how long it took to say (`spokenMs`). A no, and
   * leaving it, always count.
   * @param {boolean|string|null} value
   * @param {{id?:string, startedAt?:number, at?:number, spokenMs?:number, how?:string}} [when]
   */
  function give(value, { id = '', startedAt, at, spokenMs: took, how = 'answer', voice = false } = {}) {
    if (!approval) return false;
    if (id && String(id) !== approval.id) {
      log(`assistant approval: ${how} to another question, not taken`);
      return false;
    }
    const answer = approval.open ? (typeof value === 'string' ? value : null) : value === true;
    const giving = approval.open ? typeof answer === 'string' && !!answer.trim() : answer === true;
    // An email that's been changed, or has waited: a yes aloud isn't the one to send it (compose.js voiceMayApprove). It stays open.
    if (giving && voice && approval.voiceOk && !approval.voiceOk()) {
      log(`assistant approval: ${how} to an email that was changed or has waited, not taken`);
      working(REVIEW_PILL);
      return false;
    }
    if (giving) {
      const began = begunAt({ startedAt, at, spokenMs: took }, now);
      if (tooSoon(approval.askedAt, began, armMs)) {
        log(`assistant approval: ${how} too soon (${Math.round(began - approval.askedAt)} ms after the question), not taken`);
        working(TOO_SOON);
        return false;
      }
    }
    approval.settle(answer);
    return true;
  }

  return {
    /** Whether a model is set up to take commands. */
    ready: () => model.ready(),

    /**
     * A task is about to start (voice-runner.js): the screen is read now (agent/read-ahead.js keeps it a second, used
     * only if nothing changed), and the way to the actions model is opened meanwhile (model-jobs.js preconnect: free,
     * no key sent, at most once a minute).
     */
    readAhead(options = {}) {
      host.readAhead(options);
      Promise.resolve(model.preconnect?.()).catch((err) => log('couldn’t open the way to the actions model:', err.message));
    },

    /** Research owns the usual stop button and approvals, without observing the
     * desktop. A failed read can enter UI control only after an explicit yes. */
    // Only with something to read pages with (webReady): otherwise a search opens in the browser, as before.
    canResearch: (goal) => !!web && webReady() && searchRequestIntent(goal),
    async research(goal, { context = '' } = {}) {
      if (!web || !webReady() || !searchRequestIntent(goal)) return { handled: false };
      const task = await beginOr('Searching the internet', { kind: 'research' });
      if (!task) return { handled: true, ok: false, text: YOURS_FIRST };
      /** How it went, for its card: found, or handed on to be done by hand (that's the next task's to say), or not. */
      const took = (result) => {
        task.ok = !!result && result.ok !== false;
        return result;
      };
      let decision = null;
      const progress = (phase, label, active = true) => {
        if (current !== task || task.controller.signal.aborted) return;
        onResearch({ active, phase, label, goal: decision?.goal || goal,
          ...(decision ? { scrapeConfidence: decision.scrapeConfidence, strategyReason: decision.reason } : {}) }, task);
        if (active) working(label);
      };
      /**
       * Asks before doing it by hand. `tried`: reading was tried and failed. Asked the way a person would: what he
       * was asked for they know, and why reading fell short is for his log. On 2026-11-21 he said all of it aloud:
       * "I couldn’t read this in the background: Background research reached its reading limit before finding enough
       * evidence. Should I do “Search the web for college football games on Saturday, November 21, 2026 tonight,
       * including matchups, kickoff times, and TV or streaming cha” by hand instead? Say yes or no."
       */
      const interaction = async (why, { tried = false } = {}) => {
        progress('review', why, false);
        log('research: asking to do it by hand:', String(why || 'background reading isn’t enough').slice(0, 220), Number.isFinite(decision.scrapeConfidence) ? `(${decision.scrapeConfidence}/100)` : '');
        const allowed = await ask(`${tried ? 'I couldn’t find that by reading in the background' : 'I can’t get that by reading in the background'}. Want me to do it by hand in your browser instead`, task.controller.signal);
        if (task.controller.signal.aborted) return null;
        return allowed ? { handled: false, approvedInteraction: true, goal: decision.goal || goal, why,
          scrapeConfidence: decision.scrapeConfidence, strategyReason: decision.reason }
          : { handled: true, ok: false, text: 'Okay, I left your browser and desktop as they were.' };
      };
      try {
        if (!missingSearchTarget(goal)) progress('routing', 'Choosing how to search…');
        decision = await decideSearchRoute({ goal, context, model, signal: task.controller.signal });
        if (task.controller.signal.aborted) return null;
        if (decision.route === 'clarify') {
          const question = decision.question || 'What would you like me to search for?';
          progress('clarifying', question, false);
          return took({ handled: true, ok: true, text: question, clarification: { goal, question } });
        }
        if (decision.route !== 'scrape' || decision.scrapeConfidence < 70) return took(await interaction(decision.reason));
        progress('searching', 'Finding relevant sources…');
        const result = await researchWeb({ goal: decision.goal || goal, signedIn: signedInAsked(goal), context, model, scrape: web, signal: task.controller.signal,
          onStep: ({ phase, label }) => progress(phase === 'reading' ? 'reading' : 'thinking', phase === 'thinking' ? 'Putting the answer together…' : label) });
        if (task.controller.signal.aborted) return null;
        if (result.handled) return took(result);
        decision = { ...decision, reason: result.why || 'Background reading could not finish this.' };
        return took(await interaction(decision.reason, { tried: true }));
      } catch (error) {
        if (task.controller.signal.aborted || error?.name === 'AbortError') return null;
        // A dependency or model error never silently starts computer control.
        return { handled: true, ok: false, text: error?.message || 'Background research could not start.' };
      } finally {
        // Its own bar only: a search begun since has the bar now (research-presentation.js owner).
        onResearch({ active: false }, task);
        end(task);
      }
    },

    /** Whether a task could be shown a picture of a window: one can be taken, and a model for actions reads it. */
    canSee: async () => host.canPicture() && (await model.canSee().catch(() => false)),
    /** A model ticked for actions reads pictures, whether or not one may be taken here (main.js askForPictures). */
    sees: () => model.canSee().catch(() => false),

    /** Whether a question is waiting on the user. */
    get asking() {
      return !!approval;
    },
    /** The question that's waiting, or null: `open`, it wants an answer of their own (one of `options`, when there are any), not a yes or a no. */
    get asked() {
      return approval ? { label: approval.label, options: [...approval.choices], open: approval.open, ...(approval.compose ? { compose: approval.compose } : {}) } : null;
    },
    /** The waiting question's id ('' with none), for an answer from elsewhere to name (remote-hands.js). */
    get askedId() {
      return approval?.id || '';
    },

    /**
     * A question only the user can settle, asked on its own: the conversation's (which of two people it means), or
     * anyone's with no task of the assistant's running. Their answer: one of `options` when they chose one, else
     * their own words; null when it went unanswered, or they called it off.
     * @param {{question:string, options?:string[]}} asked
     * @returns {Promise<string|null>}
     */
    async inquire({ question, options = [] } = {}) {
      const label = String(question ?? '').replace(/\s+/g, ' ').trim().replace(/[.?!]+$/, '').slice(0, 300);
      if (!label) return null;
      const task = await beginOr(taskCaption(label), { kind: 'question' });
      if (!task) return null;
      try {
        return await ask(label, task.controller.signal, { options, open: true });
      } finally {
        end(task);
      }
    },

    /**
     * The same question, for a command the matcher knows, heard on the always-on mic:
     * 👍, Allow or a spoken yes; no answer is a no; "stop" and the × end it.
     * @param {{compose?:string, idleMs?:number, quiet?:boolean, kind?:'text'}} [more]  an email waiting on this question (compose.js):
     *   `compose` is its draft's id, and the question waits COMPOSE_IDLE_MS (or `idleMs`) with nobody editing it, not a
     *   minute. `quiet`: its words are private (an email asked about whole): they stay out of the log. `kind` 'text': a
     *   text's (ask)
     */
    async confirm(label, more = {}) {
      // A question, not work: his window's card of what he's doing doesn't show it as a task (main.js assistantWork).
      const task = await beginOr(taskCaption(label), { kind: 'question' });
      if (!task) return false;
      const compose = typeof more?.compose === 'string' ? more.compose.slice(0, 120) : '';
      const idleMs = Number(more?.idleMs) > 0 ? Number(more.idleMs) : compose ? COMPOSE_IDLE_MS : 0;
      const kind = more?.kind === 'text' ? { kind: 'text' } : {};
      try {
        return await ask(label, task.controller.signal, compose || idleMs || more?.quiet === true ? { compose, idleMs, quiet: more?.quiet === true, voiceOk: typeof more?.voiceOk === 'function' ? more.voiceOk : null, ...kind } : kind);
      } finally {
        end(task);
      }
    },

    /**
     * An email waiting on this question was changed by its page: the question isn't left to time out while it's
     * being worked on. `id`: the draft's or the question's.
     * @returns {boolean} whether there was such a question
     */
    touch(id) {
      if (!approval?.compose || ![approval.compose, approval.id].includes(String(id))) return false;
      approval.rearm();
      return true;
    },

    /**
     * @param {string} goal  what the user said
     * @param {{note?:string, pick?:boolean, meant?:string, ways?:string[], show?:boolean, onChose?:Function}} [options]  note: a
     *   learned way of doing it that failed, and where; pick: a search is waiting for its result to be pressed; meant:
     *   in conversation, what the goal was taken to mean; ways: the user's earlier answers to its questions, as lines
     *   such as "Hulu profile: Krish", which it goes by without asking again; onChose: called with {about, choice} as
     *   soon as they answer a question of this task's (createAssistant's, when none is given); show: "how do I…?",
     *   pointed out on screen and never done (agent/loop.js runGuide), coming back with `shown`, what was pointed at;
     *   resume: this task as an earlier go of it left it, from that go's result. It holds the user's own words (what
     *   was sent, to whom): kept in memory by whoever asked, and never logged, saved or sent anywhere
     * @returns {Promise<{ok:boolean, text:string, trace?:object[], chose?:{about:string, choice:string}[], did?:string[], shown?:{name:string, say:string}[], resume?:object, cancelled?:true}|null>}
     *   null: cancelled, with nothing done; cancelled: called off after doing something, `did` saying what (no words
     *   to say: it's still called off); did (not done): what it got done before it stopped, in plain words; trace (when done, and no choice of theirs decided a step): the steps, for
     *   learned.js; chose (when any, done or not): what the user answered to a question it asked them, for the caller
     *   to remember and give back as `ways`. A cancelled task returns none: onChose has had each as it was made
     */
    async run(goal, { note = '', pick = false, meant = '', ways = [], show = false, resume = null, onChose: chose = onChose } = {}) {
      // A new command replaces one still running (but another app's never replaces the user's: beginOr).
      const task = await beginOr('');
      if (!task) return { ok: false, text: YOURS_FIRST };
      working();
      /** The step of a plan it's on, for the pill to count. */
      let place = null;
      const line = (label = '') => (place ? stepLine(place.index, place.total, label || place.label) : label);
      try {
        // A picture of the window is offered only when one can be taken and a model for actions can read it.
        const see = host.canPicture() && (await model.canSee().catch(() => false));
        // Where the task's time goes, for the log (step-clock.js): the model's answer is said with the line it led to.
        const clock = createStepClock();
        let thought = '';
        // A plan held up on the pill to be read: lines for the pill until then wait, the last of them shown when it's up.
        let heldUntil = 0;
        let held = null;
        const toPill = (text) => {
          const left = heldUntil - Date.now();
          clearTimeout(held);
          held = null;
          if (left <= 0) return working(text);
          held = setTimeout(() => {
            held = null;
            if (current === task) working(text);
          }, left);
        };
        // Anything else put on the pill (a question) is never covered by a line held back from before it.
        const unhold = () => {
          clearTimeout(held);
          held = null;
          heldUntil = 0;
        };
        task.unhold = unhold;
        const thoughtLine = () => {
          const line = thought;
          thought = '';
          return line;
        };
        // With the turn at the pointer and keys: behind anything else at work there, never beside it.
        // `show`: "how do I…?", shown by pointing and never done (agent/loop.js runGuide), with the turn all the same.
        const result = await acting(task, 'your task', () => (show ? runGuide : runPlannedAgent)({
          goal,
          meant,
          note,
          pick,
          ways,
          // Kept as they answer: a task called off afterwards (every new command calls off the one running) returns nothing.
          onChose: (one) => chose(one),
          previous,
          ...(resume && !show ? { resume } : {}),
          host,
          model,
          platform,
          see,
          // A code that comes by text can be typed for a sign-in (enter_code): told to the model only then.
          codes: !!codes?.ready,
          // A part of it on websites is the linked Chrome extension's, stopped with this task: its questions and steps come to this pill.
          // Where things were in the apps he's worked in, for the plan (agent/app-map.js).
          ...(appMap && !show ? { map: appMap } : {}),
          ...(chrome?.linked() && !show ? { web: (text, options) => chrome.run(text, options) } : {}),
          signal: task.controller.signal,
          // Nobody there isn't a no: null, and the task says what it's waiting for (voice-runner.js "keep going").
          confirm: ({ label, keep = null }) => ask(label, task.controller.signal, { silence: null, keep }),
          allowed: (keep) => !!allowed?.has(keep),
          // A fork only the user can settle (which account, which of two people): the task waits on their answer.
          inquire: ({ question, options }) => ask(String(question ?? '').replace(/[.?!]+$/, ''), task.controller.signal, { options, open: true }),
          // The plan is read off the pill while its first step is done (toPill): nothing waits for it.
          onPlan: () => undefined,
          onStep: (step) => {
            const spent = clock.mark(step);
            if (spent.model !== undefined) thought = ` · thought ${took(spent.model)}`;
            // A task that's been replaced keeps logging, but leaves the pill to the new one.
            if (step.phase === 'asking') unhold();
            if (step.phase === 'task') {
              task.caption = step.caption;
              if (step.by !== 'goal') log('assistant task:', JSON.stringify(step.caption));
              if (current === task) toPill(task.step);
            } else if (step.phase === 'thinking' || step.phase === 'acting') {
              if (current === task) toPill(line(step.phase === 'acting' ? step.label : ''));
            } else if (step.phase === 'planning') {
              if (current === task) toPill(PLANNING);
            } else if (step.phase === 'plan') {
              log('assistant plan:', `${JSON.stringify(step.labels)}${thoughtLine()}`);
              if (current === task && step.labels.length > 1) {
                unhold();
                working(planSummary(step.labels));
                heldUntil = Date.now() + PLAN_HOLD_MS;
              }
            } else if (step.phase === 'step') {
              place = step;
              if (current === task) toPill(line());
            } else if (step.phase === 'paths') {
              log('assistant ways:', step.paths.join(' · '));
            } else if (step.phase === 'ahead') {
              log('assistant ahead of its plan:', JSON.stringify(step.labels));
            } else if (step.phase === 'switching') {
              log('assistant switches way:', step.why);
              if (current === task) {
                unhold();
                working(SWITCHING);
              }
            } else if (step.phase === 'replanning') {
              log(`assistant replan (${step.attempt} of ${step.of}): ${step.why}`);
              if (current === task) {
                unhold();
                working(REPLANNING);
              }
            } else if (step.phase === 'seen') log(`assistant sees ${step.app} — ${JSON.stringify(step.window || '')}: ${step.elements} controls${spent.read >= 1 ? ` · read ${took(spent.read)}` : ''}${logScreens ? `\n${step.screen}` : ''}`);
            else if (step.phase === 'acted') log(`assistant ${step.ok ? 'did' : 'couldn’t'}: ${step.label}${step.detail ? ` (${private_(step.detail)})` : ''}${thoughtLine()}${spent.act !== undefined ? ` · did ${took(spent.act)}` : ''}${logScreens && step.changes ? ` → ${step.changes}` : ''}`);
            else if (step.phase === 'invalid') log(`assistant reply unusable${step.code ? ` (${step.code})` : ''}:`, `${step.detail}${thoughtLine()}`);
            else if (step.phase === 'unseen') log('assistant couldn’t read the screen:', step.detail);
          }
        }), { hands: !show });
        // Stopped while it waited its turn: nothing was done.
        if (result === UNTURNED) return null;
        log('assistant:', JSON.stringify(goal), '→', result.cancelled ? 'cancelled' : result.ok ? 'done' : 'not done', JSON.stringify(result.say), `· ${result.actions} steps · ${result.calls} model calls${result.pictures ? ` · ${result.pictures} picture${result.pictures > 1 ? 's' : ''}` : ''} · ${clock.summary()}`);
        // One only shown wasn't done: the task that may follow it ("yes, do it") isn't told it was.
        previous = [...previous, { said: goal.slice(0, 200), result: show ? 'shown to the user, not done' : result.cancelled ? 'cancelled' : result.ok ? 'done' : `failed: ${result.say}`.slice(0, 200) }].slice(-REMEMBERED);
        // `did`: what a task that stopped part way got done (loop.js didFrom), carried to whoever asked for it, so
        // "The AI model’s replies didn’t make sense" isn't taken for nothing done (2026-12-15: chatgpt.com had opened,
        // and his brain told the user it hadn't). One called off with something done says what, and is still called off.
        const did = !result.ok && Array.isArray(result.did) && result.did.length ? { did: result.did } : {};
        // What it had begun to send goes with it too, seen through or not (voice-runner.js: "keep going").
        if (result.cancelled) return did.did || result.resume?.effects?.length ? { ok: false, cancelled: true, text: '', ...did, ...(result.resume ? { resume: result.resume } : {}) } : null;
        task.ok = !!result.ok;
        return { ok: result.ok, text: result.say || (result.ok ? 'Done.' : 'That didn’t work.'), ...(result.ok && result.trace?.length ? { trace: result.trace } : {}), ...(result.chose?.length ? { chose: result.chose } : {}), ...(result.shown?.length ? { shown: result.shown } : {}), ...did, ...(result.resume ? { resume: result.resume } : {}) };
      } finally {
        end(task);
      }
    },

    /**
     * A task learned before (learned.js), done again without the model.
     * @returns {Promise<{ok:true, text:string}|{ok:false, cancelled?:boolean, step:number, detail:string}>}
     */
    async replay(entry, goal) {
      const task = await beginOr(taskCaption(goal));
      // Left to the user's own task, as a learned way they took over is: nothing else takes it up.
      if (!task) return { ok: false, takeover: true, step: 0, detail: YOURS_FIRST };
      working(REPLAYING);
      try {
        const result = await acting(task, 'your task', () => replaySteps({
          steps: entry.steps,
          goal,
          host,
          platform,
          signal: task.controller.signal,
          onStep: (step) => {
            if (step.phase === 'acting' && current === task) working(step.label);
          }
        }));
        if (result === UNTURNED) return { ok: false, cancelled: true, step: 0, detail: 'stopped before it began' };
        log('assistant replay:', JSON.stringify(goal), result.ok ? 'done' : `stopped at step ${result.step + 1}: ${private_(result.detail)}`);
        if (!result.ok) return result;
        task.ok = true;
        previous = [...previous, { said: goal.slice(0, 200), result: 'done' }].slice(-REMEMBERED);
        return { ok: true, text: REPLAYED };
      } finally {
        end(task);
      }
    },

    /**
     * A task done somewhere else (the linked Chrome extension's, chrome-link.js),
     * on this pill, stopped like any other: `start` gets the signal that stops it.
     * @returns {Promise<{ok:boolean, text:string}|null>} null: cancelled
     */
    async elsewhere(goal, start) {
      const task = await beginOr(taskCaption(goal));
      if (!task) return { ok: false, text: YOURS_FIRST };
      working();
      try {
        // The Chrome extension's agent, at work in Chrome: it has the turn, as a task of his own would.
        const result = await acting(task, 'the Chrome extension', () => start(task.controller.signal));
        if (result === UNTURNED) return null;
        task.ok = result?.ok === true;
        return result;
      } finally {
        end(task);
      }
    },

    /** What the task done elsewhere is doing now, for the pill. */
    step(label) {
      if (current) working(String(label || ''));
    },

    /**
     * That task's question for the user: 👍, Allow or a spoken yes, as for the assistant's own. With `options`, or
     * `open`, it's one they answer in their own words, and what comes back is their answer or null. `kind` 'text': a
     * text's (ask). A yes or no nobody gave is null, as it is to the assistant's own: no yes, and no "no" either.
     */
    question(label, more = {}) {
      const which = more?.open === true || (Array.isArray(more?.options) && more.options.length > 0);
      const kind = more?.kind === 'text' ? { kind: 'text' } : {};
      return current ? ask(String(label).replace(/[.?!]+$/, ''), current.controller.signal, which ? { options: more.options, open: true, ...kind } : { ...kind, silence: null, keep: more?.keep || null }) : Promise.resolve(which ? null : false);
    },

    get running() {
      return !!current;
    },
    /** What the task at work is, in the words it was begun with: for another device that asks (remote-hands.js). */
    get doing() {
      return current ? String(current.caption || '').slice(0, 200) : '';
    },

    /** Stops the task running, and resolves once it has (or after a moment). */
    /**
     * `only`: stop that task, if it's still the one at work (a search's Stop, clicked as it ended). `commands`: the
     * spoken commands' clicks and keys waiting their turn (or at work) are stopped too (acting-lock.js stopCommands):
     * Stop is for everything, but not when another app calls off its own task (main.js). `butMine`: called by a spoken
     * command taking over from the task, which isn't stopped itself.
     */
    async cancel(only = null, { commands = !only, butMine = false } = {}) {
      if (commands) lock.stopCommands?.({ butMine });
      const task = current;
      if (!task || (only && task !== only)) return;
      task.controller.abort();
      working(STOPPING);
      await Promise.race([task.done, pause(STOP_MS)]);
    },

    /**
     * The pill's Allow / Don't, or an answer given any other way. To an open question: their words (or the option
     * clicked), and null or false to leave it unanswered. A yes is only ever `true`: words aren't one.
     */
    /** `when`: which question it answers (`id`), and when it began (give). @returns {boolean} whether it was taken */
    answer(value, when = {}) {
      return give(value, { how: 'an answer', ...when });
    },

    /** Its question, asked again: what came back wasn't a yes or a no. @returns {boolean} whether one's waiting */
    reask() {
      if (!approval) return false;
      const draft = { ...(approval.compose ? { compose: approval.compose } : {}), ...(approval.kind === 'text' ? { kind: 'text' } : {}) };
      prompt.show(`${approval.label}?`, { options: approval.choices, open: approval.open, again: true, ...draft }, { id: approval.id });
      listen(approval.label, { options: approval.choices, open: approval.open, again: true, ...draft }, { id: approval.id });
      return true;
    },

    /**
     * A spoken command, if it's for the assistant: an answer, or "stop". `when`: when it began (`startedAt`), if
     * that's known; else it came just now, and began about as long ago as it took to say.
     */
    heard(text, when = {}) {
      const said = { how: 'a spoken answer', spokenMs: spokenMs(text), ...when };
      if (approval?.open) {
        // Their own words are the answer; "never mind" leaves it unanswered.
        give(STOP.test(text) ? null : String(text ?? ''), said);
        return true;
      }
      if (approval) {
        const answer = approvalAnswer(text);
        if (answer) give(answer === 'yes', { ...said, voice: true });
        else {
          const draft = { ...(approval.compose ? { compose: approval.compose } : {}), ...(approval.kind === 'text' ? { kind: 'text' } : {}) };
          prompt.show(`${approval.label}?`, { again: true, ...draft }, { id: approval.id });
          listen(approval.label, { again: true, ...draft }, { id: approval.id });
        }
        return true;
      }
      if (current && STOP.test(text)) {
        current.controller.abort();
        lock.stopCommands?.();
        return true;
      }
      return false;
    },

    /** The mic, opened for a spoken yes, stopped with none: the pill goes back to waiting, not to "No command heard". */
    micEnded(voice) {
      if (approval && (voice?.phase === 'answer' || voice?.active === false)) working(approval.open ? WAITING_ANSWER : WAITING);
    },

    /** A pose the camera fired that went to something else (a ringing timer stopped): noted, so its hold is known. */
    sawPose(name, { at = now(), holdMs } = {}) {
      poses.saw(name, at, holdMs);
    },

    /**
     * A gesture, if it answers a question: 👍 yes, 👎 no. A question that wants their own answer takes only 👎, for
     * "leave it". A 👍 counts only when its pose began once the question had been up `armMs`: one held up from before
     * (turning the volume up, its binding, again and again) is taken by the question, so it doesn't go on doing that,
     * and answers nothing until it's put down and made again. Every pose is noted, question or not (sawPose).
     * @param {{at?:number, holdMs?:number}} [when]  when it fired, and how long a pose is held before it does (the settings')
     */
    gesture(name, { at = now(), holdMs } = {}) {
      const pose = poses.saw(name, at, holdMs);
      if (!approval || !['Thumb_Up', 'Thumb_Down'].includes(name)) return false;
      if (approval.open) {
        if (name !== 'Thumb_Down') return false;
        approval.settle(null);
        return true;
      }
      if (name === 'Thumb_Down') {
        approval.settle(false);
        return true;
      }
      if (tooSoon(approval.askedAt, pose.startedAt, armMs)) {
        // Said once a hold, not at each of its repeats.
        if (!pose.held) log(`assistant approval: a 👍 begun ${Math.round(pose.startedAt - approval.askedAt)} ms after the question, not taken`);
        working(pose.startedAt < approval.askedAt ? THUMB_HELD : TOO_SOON);
        return true;
      }
      // An email that's been changed, or has waited: a 👍 isn't the one to send it (compose.js voiceMayApprove).
      if (approval.voiceOk && !approval.voiceOk()) {
        if (!pose.held) log('assistant approval: a 👍 to an email that was changed or has waited, not taken');
        working(REVIEW_PILL);
        return true;
      }
      approval.settle(true);
      return true;
    },

    /** For Settings: the saved models (keys masked), and changes to them. */
    connections: {
      list: () => connectionSummary(),
      save: (input) => saveConnection(input),
      remove: (id) => clearConnection(id),
      uses: (id, uses) => setConnectionUses(id, uses)
    }
  };
}
