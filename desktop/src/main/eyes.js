/**
 * His live eyes: the screen watched while a task runs, so he knows at once when a step changed something and when the
 * screen has come to rest (the user's choice, 2026-12-24: during tasks only). Before, each step was followed by
 * reading the window over and over for 420 ms at most, and a change no control shows was "nothing happened", said of
 * steps that had worked.
 *
 * The watching is native/jester-eyes's: a ScreenCaptureKit stream of the display being worked on (Jester's own windows
 * left out) or of one window behind yours, small and slow, compared with itself in its own memory. Only what changed
 * where, and that it's still, comes here. Nothing is saved, by it or here. A picture comes out of it only when asked
 * for (`crop`), with the places given blacked out, and goes to a model only by the ways a picture always has
 * (window-shot.js, whose refusals stand in front of this).
 *
 * Everything here gives way: with no helper (Windows, not built), no Screen Recording, the switch off, a password
 * being typed, a helper that's died or is slow, each call answers null (or false) at once or within its time, and
 * whoever asked reads the window as before. So null is never "nothing changed": it's "I couldn't see". That goes too
 * for what changed only where something keeps moving (a film, a caret), and for one window watched by itself, whose
 * menus are windows of their own: the helper can't tell those from nothing, so neither is said to be.
 *
 * A helper that's stuck says nothing either, and that isn't a still screen. So it's asked whether it's there at each
 * step, and until it has answered nothing is "nothing changed" (2026-12-24: one that froze in the middle of a task went
 * on being taken for a screen on which every step did nothing). And it's asked again once a step has been quiet for as
 * long as it was given: it answers in turn with what it sees, so its answer says that everything before it has been told
 * (the same day: one 350 ms behind had answered the first question in time, and told of each change after "nothing" had
 * been said). A healthy one takes less than a millisecond over that.
 *
 * Its first look takes about 2.5 s (macOS starting its capture for a new process, measured 2026-12-24), the next ones
 * 0.1 s. So `start` needn't be waited on, and the helper is kept for a while after a task, doing nothing.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXE = 'jester-eyes';

/** The built helper, or null: inside the app when packaged, else `npm run eyes`'s (jester-app.mjs builds it too). */
export function eyesPath({ resourcesPath = null, platform = process.platform } = {}) {
  if (platform !== 'darwin') return null;
  const file = resourcesPath ? path.join(resourcesPath, EXE) : path.resolve(here, '../../native/jester-eyes/build', EXE);
  return fs.existsSync(file) ? file : null;
}

/** Frames a second at most: a still screen sends none. 0.4% of one core at this, measured 2026-12-24. */
const FPS = 8;
/** From something changing on the screen to it being known here, over and above the wait for the next frame. */
const LAG_MS = 60;
/** The first start has macOS's own capture to wait for. */
const START_MS = 9000;
const PICTURE_MS = 1500;
/** Reading words: the first time, Vision loads what it reads with. */
const READ_MS = 6000;
/** Whether it's there at all: said by the queue its frames come on, which has nothing slow to do. */
const THERE_MS = 1000;
/** This many requests in a row with no answer: it's stuck, and ended. */
const MOST_UNANSWERED = 3;
/** One that died or lost its stream in the middle of a task is started again, this many times a task. */
const MOST_RESTARTS = 3;
const RESTART_MS = 300;
/** After a task it's kept this long, idle, so the next one's eyes are open at once. */
export const LINGER_MS = 10 * 60_000;
/** What changed is remembered this long, for `changedSince`. */
const KEEP_CHANGES_MS = 60_000;
const KEEP_CHANGES = 400;

/** {x, y, w, h}, from that or from Electron's {x, y, width, height}; null when it isn't a place. */
function rectOf(value) {
  const rect = { x: value?.x, y: value?.y, w: value?.w ?? value?.width, h: value?.h ?? value?.height };
  return Object.values(rect).every(Number.isFinite) && rect.w >= 0 && rect.h >= 0 ? rect : null;
}
const meet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Whether most of `rect` is in `area`: on a display, no other one can hold more of it. */
function mostlyIn(rect, area) {
  const w = Math.min(rect.x + rect.w, area.x + area.w) - Math.max(rect.x, area.x);
  const h = Math.min(rect.y + rect.h, area.y + area.h) - Math.max(rect.y, area.y);
  return w > 0 && h > 0 && w * h > (rect.w * rect.h) / 2;
}

/**
 * @param {object} deps
 * @param {string|null|(() => string|null)} deps.binary  native/jester-eyes's program (eyesPath), looked for at each
 *   start when it's a function: one built while Jester runs is found
 * @param {(file:string, args:string[], options:object) => import('node:child_process').ChildProcess} deps.spawnImpl
 * @param {() => boolean} [deps.allowed]  whether macOS lets him see the screen (Screen Recording). Never asked for here
 * @param {() => number[]} [deps.pids]  Jester's own processes, whose windows are left out of what's watched
 * @param {(state:string) => void} [deps.onChange]  `state` is another
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {() => number} [deps.now]
 */
export function createEyes({ binary, spawnImpl, allowed = () => true, pids = () => [process.pid], onChange = () => undefined, log = () => undefined, now = Date.now }) {
  const find = () => (typeof binary === 'function' ? binary() : binary) || null;
  let enabled = true;
  let child = null;
  let buffered = '';
  let asks = 0;
  /** Requests waiting for their answer: id → resolve. */
  const waiters = new Map();
  /** Those of them that only ask whether it's there. */
  const checks = new Set();
  /** When the latest question that's been answered was asked: every change before that has been told. */
  let provenAt = -Infinity;
  /** The question asked a little after `changedSince` was, so that the next can be answered. */
  let proving = null;
  /** Requests in a row that got no answer in their time. */
  let unanswered = 0;
  /** What's to be watched, while a task wants it: {target, key, fps}. */
  let wanted = null;
  /** The start that's under way, given to whoever asks for the same. */
  let starting = null;
  let watching = false;
  /** False while it looks away (Secure Input, a display that's off). */
  let sight = true;
  let paused = false;
  /** Since when it has seen everything: a time before that can't be answered for. */
  let since = Infinity;
  let restarts = 0;
  /** Past MOST_RESTARTS: closed until the task ends, however often it's asked for (2026-12-24: each of the task's looks
      asked again, and began the count anew). */
  let givenUp = false;
  let restartTimer = null;
  let lingerTimer = null;
  /** The user pressed Stop in macOS's own recording menu: that's a no, until they switch it on again or restart him. */
  let stoppedByYou = false;
  let refusedOnce = false;
  /** {at, rects, share}, the newest last. */
  let changes = [];
  /** {at, rects}: what changed where something keeps moving. A film, or news in it: it can't be told. */
  let movers = [];
  /** What's been let go of those goes up to here: before it, not everything is known. */
  let forgotten = 0;
  /** When his last step was, as the helper was told. */
  let actedAt = 0;
  /** The part of the screen that's watched: a display's. */
  let shown = null;
  /** When the screen last changed (not a mover coming to rest, which is dated back to when it did). */
  let lastChange = 0;
  const listeners = new Map();
  const settlers = new Set();
  let told = '';

  /** The last of a list as long as it may be, and as far back. */
  function kept(list) {
    const oldest = now() - KEEP_CHANGES_MS;
    if (list.length <= KEEP_CHANGES && !(list[0]?.at < oldest)) return list;
    return list.filter((each, index) => {
      if (index >= list.length - KEEP_CHANGES && each.at >= oldest) return true;
      forgotten = Math.max(forgotten, each.at);
      return false;
    });
  }
  function forget() {
    changes = [];
    movers = [];
    forgotten = 0;
    lastChange = 0;
    actedAt = 0;
  }

  const lag = () => 1000 / (wanted?.fps || FPS) + LAG_MS;
  const canSee = () => enabled && watching && sight && !paused && !!child;
  const may = () => {
    try {
      return allowed() === true;
    } catch {
      return false;
    }
  };

  function state() {
    if (!enabled) return 'off';
    if (stoppedByYou) return 'stopped-by-you';
    if (!child && !find()) return 'missing';
    if (!may()) return 'not-allowed';
    if (!wanted) return 'idle';
    if (!watching) return 'starting';
    return canSee() ? 'watching' : 'away';
  }

  /** Says a state that's new, and lets whoever waits on the screen see it. */
  function changed() {
    const is = state();
    if (is !== told) {
      told = is;
      onChange(is);
    }
    lookAgain();
  }

  /** Whoever waits for the screen to settle looks at it afresh. */
  const lookAgain = () => {
    for (const look of [...settlers]) look();
  };

  function emit(name, event) {
    for (const listener of listeners.get(name) || []) {
      try {
        listener(event);
      } catch (err) {
        log('eyes: a listener failed:', err.message);
      }
    }
  }

  // --- the helper ------------------------------------------------------------------------------------------------

  function spawn() {
    if (child) return true;
    const file = find();
    if (!file) return false;
    let started;
    try {
      started = spawnImpl(file, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      log('eyes: couldn’t start their helper:', err.message);
      return false;
    }
    child = started;
    buffered = '';
    unanswered = 0;
    started.stdout?.setEncoding?.('utf8');
    started.stdout?.on('data', (chunk) => {
      if (child !== started) return;
      buffered += chunk;
      let at;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, at).trim();
        buffered = buffered.slice(at + 1);
        if (line) heard(line);
      }
    });
    started.stderr?.on('data', (chunk) => log('eyes:', String(chunk).trim().slice(0, 300)));
    started.stdin?.on('error', () => undefined);
    started.on('error', (err) => {
      log('eyes: their helper failed:', err.message);
      gone(started, err.message);
    });
    started.on('exit', (code, signal) => gone(started, signal || code));
    // What it was told before it died is told again.
    if (paused) send({ op: 'pause' });
    return true;
  }

  /** It ended: everything asked of it is answered null, and a task still under way gets it back. */
  function gone(which, why) {
    if (child !== which) return;
    child = null;
    lost();
    for (const resolve of [...waiters.values()]) resolve(null);
    waiters.clear();
    if (wanted) again(`their helper ended (${why})`);
    changed();
  }

  /** Not seeing any more: what's known of the screen stops here. */
  function lost() {
    watching = false;
    sight = true;
    since = Infinity;
    provenAt = -Infinity;
    clearTimeout(proving);
    proving = null;
  }

  /** Started again in a moment, for a task that's still going, a few times at most. */
  function again(why) {
    if (!wanted || !enabled || stoppedByYou || restartTimer) return;
    if (restarts >= MOST_RESTARTS) {
      log(`eyes: ${why}; left closed for this task`);
      givenUp = true;
      wanted = null;
      return;
    }
    restarts += 1;
    log(`eyes: ${why}; opened again`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (wanted && !watching && !starting) void open();
    }, RESTART_MS);
    restartTimer.unref?.();
  }

  function send(command) {
    if (!child?.stdin?.writable) return false;
    child.stdin.write(`${JSON.stringify(command)}\n`);
    return true;
  }

  /**
   * The answer to `command`, or null: none in time, or no helper to ask. `slow`: one it does beside its watching and
   * that can take long (words read, many controls looked at), so that a late one doesn't say the helper's stuck:
   * it's asked whether it is. `check`: that question.
   */
  function ask(command, ms, { slow = false, check = false } = {}) {
    return new Promise((resolve) => {
      const id = (asks += 1);
      const asked = child;
      const askedAt = now();
      const done = (answer) => {
        if (answer) provenAt = Math.max(provenAt, askedAt);
        clearTimeout(timer);
        waiters.delete(id);
        checks.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(() => {
        done(null);
        if (child !== asked) return;
        log(`eyes: no answer to ${command.op} in ${ms} ms`);
        if (slow) return void isThere();
        unanswered += 1;
        if (unanswered < MOST_UNANSWERED) return;
        log('eyes: their helper isn’t answering; ended');
        asked.kill?.('SIGKILL');
        gone(asked, 'not answering');
      }, ms);
      timer.unref?.();
      waiters.set(id, done);
      if (check) checks.add(id);
      if (!send({ id, ...command })) done(null);
    });
  }

  const isThere = () => ask({ op: 'status' }, THERE_MS, { check: true });

  /** Whether it may be stuck: it hasn't said yet that it's there, or the last it was asked went unanswered. */
  const inDoubt = () => checks.size > 0 || unanswered > 0;

  function heard(line) {
    let said;
    try {
      said = JSON.parse(line);
    } catch {
      return;
    }
    if (!said || typeof said !== 'object') return;
    if (said.event) return event(said);
    unanswered = 0;
    waiters.get(said.id)?.(said);
  }

  const placesIn = (said) => (Array.isArray(said.rects) ? said.rects : []).map(rectOf).filter(Boolean);

  function event(said) {
    if (said.event === 'sight') {
      sight = said.on === true;
      // What happened while it looked away isn't known: from here on it is.
      if (watching) since = sight ? now() : Infinity;
      if (!sight) log(`eyes: looking away (${said.why === 'secure' ? 'something is taking a password' : said.why || 'no picture'})`);
    } else if (said.event === 'stopped') {
      lost();
      if (said.why === 'you') {
        stoppedByYou = true;
        wanted = null;
        log('eyes: you stopped the watching from the menu bar; closed until it’s switched on again');
      } else again(`the stream ended (${String(said.why || '').slice(0, 120)})`);
    } else if (!watching) return;
    else if (said.event === 'changed') {
      const at = Number.isFinite(said.at) ? said.at : now();
      changes.push({ at, rects: placesIn(said), share: Number.isFinite(said.share) ? said.share : 0 });
      changes = kept(changes);
      lastChange = Math.max(lastChange, at);
    } else if (said.event === 'moved') {
      movers.push({ at: Number.isFinite(said.at) ? said.at : now(), rects: placesIn(said) });
      movers = kept(movers);
    }
    emit(said.event, said);
    // Several a second while something moves, and none of them another state.
    if (said.event === 'changed' || said.event === 'still') lookAgain();
    else if (said.event !== 'moved') changed();
  }

  // --- opening and closing them -----------------------------------------------------------------------------------

  /** Has what's wanted watched: true once it is. */
  function open() {
    const mine = wanted;
    const run = (async () => {
      if (!spawn()) return false;
      const own = (() => {
        try {
          return pids();
        } catch {
          return [];
        }
      })();
      sight = true;
      const answer = await ask({ op: 'start', ...mine.target, fps: mine.fps, exclude: [...new Set([process.pid, ...own])].filter((pid) => Number.isInteger(pid) && pid > 0) }, START_MS);
      // Stopped, or sent to watch something else, while it was starting.
      if (wanted !== mine) return false;
      if (answer?.ok) {
        watching = true;
        since = now();
        shown = mine.target.window ? null : rectOf(answer.rect);
        forget();
        return true;
      }
      if (answer?.need === 'permission') {
        if (!refusedOnce) log('eyes: macOS doesn’t let him see the screen, so he reads the windows as before');
        refusedOnce = true;
        wanted = null;
      } else if (answer && /^(?:no such|nothing to)\b/.test(String(answer.detail))) {
        log('eyes: couldn’t watch:', answer.detail);
        // What it watched has closed, so it was no fault of the helper's that it ended: not one of its few chances.
        restarts = Math.max(0, restarts - 1);
        wanted = null;
      } else if (child) {
        // macOS's capture service goes and comes back between one stream and the next, now and then: the start it
        // was in the middle of fails, and the one after works (2026-12-24).
        again(answer ? `couldn’t watch: ${String(answer.detail || '').slice(0, 200)}` : 'no answer to the start');
      }
      return false;
    })().finally(() => {
      if (starting === run) starting = null;
      changed();
    });
    starting = run;
    return run;
  }

  /**
   * Watches, for a task that's starting (or that has moved to another display or window). Give one of `window` (a
   * window's number: one that's worked on behind yours), `rect` (the window's frame: the display most of it is on) or
   * `display` (Electron's display id). The same again is no new start. Needn't be waited on.
   * @returns {Promise<boolean>}  whether it's watching
   */
  function start({ window = null, rect = null, display = null, fps = FPS } = {}) {
    clearTimeout(lingerTimer);
    if (!enabled || stoppedByYou || givenUp || !may()) return Promise.resolve(false);
    const place = rectOf(rect);
    const target = Number.isFinite(window) && window > 0 ? { window } : Number.isFinite(display) && display > 0 ? { display } : place ? { rect: place } : null;
    if (!target) return Promise.resolve(false);
    const key = JSON.stringify([target, fps]);
    if (wanted?.key === key) {
      if (watching) return Promise.resolve(true);
      if (starting) return starting;
    }
    // The window has moved, on the display that's watched already: nothing to begin again, nor to forget.
    if (watching && target.rect && shown && wanted.fps === fps && mostlyIn(target.rect, shown)) {
      wanted = { target, key, fps };
      return Promise.resolve(true);
    }
    clearTimeout(restartTimer);
    restartTimer = null;
    wanted = { target, key, fps };
    lost();
    const opening = open();
    changed();
    return opening;
  }

  /** The task is over: the stream ends at once, and what was seen is forgotten. The helper waits a while, idle. */
  function stop() {
    if (wanted) send({ op: 'stop' });
    // Looking away was for this task: a `resume` that never came mustn't blind the next.
    if (paused) {
      paused = false;
      send({ op: 'resume' });
    }
    wanted = null;
    restarts = 0;
    givenUp = false;
    clearTimeout(restartTimer);
    restartTimer = null;
    lost();
    forget();
    clearTimeout(lingerTimer);
    lingerTimer = setTimeout(() => !wanted && close(), LINGER_MS);
    lingerTimer.unref?.();
    changed();
  }

  /** The helper ended: its stdin closing is what ends it. */
  function close() {
    const ending = child;
    child = null;
    for (const resolve of [...waiters.values()]) resolve(null);
    waiters.clear();
    try {
      ending?.stdin?.end();
    } catch {
      // Gone already.
    }
  }

  // --- what they see ----------------------------------------------------------------------------------------------

  /**
   * A step was done (`at`, ms): what it changes is its own doing, however often it's done, and isn't taken for a film.
   * Best said just before the step. `settled` says it too, from its `since`, which comes a little later: said by
   * neither, a change that's taken for a film is one that can't be told, never "nothing changed". Its answer says the
   * helper is there to see what the step does.
   */
  function acted(at = now()) {
    if (!watching || !Number.isFinite(at) || at <= actedAt) return;
    actedAt = at;
    void ask({ op: 'acted', at }, THERE_MS, { check: true });
  }

  /**
   * Waits for the screen to come to rest: something changed and then nothing has for `quietMs`, or nothing at all has
   * for `nothing` ms; and never past `within`. What keeps moving by itself (a video, a spinner, a caret) isn't
   * waited for once the helper has learned it (two seconds or so).
   * @param {object} [options]
   * @param {number} [options.quietMs]
   * @param {number} [options.nothing]  how long to give a change to begin (quietMs unless said)
   * @param {number} [options.within]
   * @param {number} [options.since]  when what's waited on was done (ms): now unless said
   * @param {AbortSignal} [options.signal]
   * @returns {Promise<{settled:boolean, changed:boolean, ms:number}|null>}  settled false: time was up (or `signal`);
   *   null: it can't be seen, or can't be told (nothing moved but what keeps moving, or what began to since is still
   *   at it: a film the step started, or a page still drawing; or the helper may be stuck, or is late: "nothing" is
   *   said only once it has answered, within `within`, a question asked after the quiet), so read the window as before
   */
  function settled({ quietMs = 250, nothing = quietMs, within = 3000, since: from = now(), signal } = {}) {
    if (!canSee() || since > from) return Promise.resolve(null);
    const began = since;
    acted(from);
    return new Promise((resolve) => {
      let timer = null;
      let asked = false;
      /** Whether everything until after the quiet time has been told: null until it's known. */
      let proven = null;
      const done = (answer) => {
        clearTimeout(timer);
        settlers.delete(look);
        signal?.removeEventListener('abort', look);
        resolve(answer);
      };
      function look() {
        if (!settlers.has(look)) return undefined;
        clearTimeout(timer);
        // Closed, or looked away for a while: what happened meanwhile isn't known.
        if (!canSee() || since !== began) return done(null);
        const at = now();
        const moved = lastChange >= from;
        const quiet = Math.max(from, lastChange);
        // A change is heard of a frame and a bit after it was: quiet for that long says nothing of the last of it.
        const need = moved ? quietMs + lag() : Math.max(quietMs, nothing, lag());
        const end = from + within;
        const still = at >= quiet + need;
        if (still && !moved && !asked) {
          asked = true;
          void isThere().then((answer) => {
            proven = !!answer;
            look();
          });
        }
        // Once it's asked, its answer is waited for, whatever has come meanwhile: one that's late tells of a change late.
        const settledNow = still && (proven === true || (moved && !asked));
        if (settledNow || proven === false || at >= end || signal?.aborted) {
          const known = moved ? !(settledNow && (inDoubt() || stillAtIt(from, at - need))) : proven && !unsureOf(from);
          return done(known ? { settled: settledNow, changed: moved, ms: at - from } : null);
        }
        timer = setTimeout(look, Math.max(1, (still ? end : Math.min(quiet + need, end)) - at));
        timer.unref?.();
        return undefined;
      }
      settlers.add(look);
      signal?.addEventListener('abort', look);
      look();
    });
  }

  /** Whether "nothing changed since `ts`" (in `place`) can't be said, though nothing's known to have. */
  const unsureOf = (ts, place = null) => inDoubt() || !!wanted?.target.window || ts <= forgotten || movers.some((mover) => mover.at >= ts && (!place || mover.rects.some((rect) => meet(rect, place))));

  /** Whether something that changed since `ts` has come to be taken for a film, and has moved since `lately`. */
  function stillAtIt(ts, lately) {
    const places = changes.filter((change) => change.at >= ts).flatMap((change) => change.rects);
    return movers.some((mover) => mover.at >= ts && mover.at >= lately && mover.rects.some((rect) => places.some((place) => meet(rect, place))));
  }

  /**
   * What has changed on the screen since `ts` (ms).
   * @param {number} ts
   * @param {{rect?:object}} [options]  only what's in this place
   * @returns {{changed:boolean, rects:object[], share:number, at:number, sure:boolean}|null}  rects: where, and where
   *   something moved that always does as well: a step's change there can't be told from it, and with only `changed` to
   *   go by, one that had worked was "nothing changed" (2026-12-24). sure: false when a change could still be on its way
   *   here (the helper hasn't answered, in the last second, a question asked late enough: `settled` asks one, and so
   *   does this, for the next time), or something moved where something always does, or it's one window that's watched
   *   and a menu of its would be another, or the helper may be stuck; null: it wasn't seen
   */
  function changedSince(ts, { rect = null } = {}) {
    if (!canSee() || !Number.isFinite(ts) || since > ts) return null;
    const place = rectOf(rect);
    const seenIn = (list) => list.filter((each) => each.at >= ts).map((each) => (place ? { ...each, rects: each.rects.filter((where) => meet(where, place)) } : each)).filter((each) => each.rects.length);
    const found = seenIn(changes);
    if (!found.length) proveSoon();
    const proven = provenAt >= ts + lag() && now() - provenAt <= THERE_MS;
    return {
      changed: found.length > 0,
      rects: [...found, ...seenIn(movers)].flatMap((each) => each.rects),
      share: found.reduce((most, change) => Math.max(most, change.share), 0),
      at: found.at(-1)?.at || 0,
      sure: found.length > 0 || (proven && !unsureOf(ts, place))
    };
  }

  /** Asks whether it's there once a change that was made by now would have been told. */
  function proveSoon() {
    if (proving) return;
    proving = setTimeout(() => {
      proving = null;
      if (canSee()) void isThere();
    }, lag() + 5);
    proving.unref?.();
  }

  /** A question about the picture, only while it can be seen and he may see it: null otherwise, or if it's refused. */
  async function picture(command, ms, options) {
    if (!canSee() || !may()) return null;
    const answer = await ask(command, ms, options);
    // A password begun, or the task over, while it was on its way: dropped here too.
    if (!answer?.ok || !canSee()) return null;
    return answer;
  }

  /** The places to black out, or null when one isn't a place: then there's no picture, not one with a password in it. */
  const masks = (list) => {
    const rects = Array.isArray(list) ? list.map(rectOf) : [null];
    return rects.every(Boolean) ? rects : null;
  };

  /**
   * A picture of what `rect` shows now. `mask` must be given (empty when there's truly nothing to hide): the caller
   * is the one who knows where the password and card fields are.
   * @param {{rect:object, mask:object[], maxWidth?:number, maxHeight?:number}} options  rects as the driver gives them
   * @returns {Promise<{jpeg:string, width:number, height:number, rect:object, masked:number}|null>}  jpeg: base64;
   *   rect: the part of the screen it shows
   */
  async function crop({ rect, mask, maxWidth = 1280, maxHeight = 1568 } = {}) {
    const place = rectOf(rect);
    const hide = masks(mask);
    if (!place || !hide) return null;
    const answer = await picture({ op: 'crop', rect: place, mask: hide, maxWidth, maxHeight }, PICTURE_MS);
    return answer?.jpeg ? { jpeg: answer.jpeg, width: answer.width, height: answer.height, rect: answer.rect, masked: answer.masked } : null;
  }

  /**
   * How these controls look: their words' colour and what's behind them, how far apart those are (1 to 21), how tall
   * the words are in points, and whether they're drawn faint, as what can't be used is. One it can't tell is left out.
   * @param {{id:any, rect:object}[]} boxes
   * @returns {Promise<{id:any, colour:string, background:string, contrast:number, textHeight:number, dimmed:boolean}[]|null>}
   */
  async function looks(boxes) {
    const asked = (Array.isArray(boxes) ? boxes : []).map((box) => ({ id: box?.id, rect: rectOf(box?.rect) })).filter((box) => box.rect);
    if (!asked.length) return canSee() ? [] : null;
    const answer = await picture({ op: 'looks', boxes: asked }, PICTURE_MS, { slow: true });
    return Array.isArray(answer?.looks) ? answer.looks : null;
  }

  /**
   * The words in a place, read off the screen by macOS on this Mac, for an app that says nothing of its controls.
   * Card numbers and codes are taken out before they get here; `mask` as in `crop`, and the same refusals go first.
   * @param {{rect:object, mask:object[]}} options
   * @returns {Promise<{lines:{text:string, rect:object, confidence:number}[], removed:number}|null>}
   */
  async function read({ rect, mask } = {}) {
    const place = rectOf(rect);
    const hide = masks(mask);
    if (!place || !hide) return null;
    const answer = await picture({ op: 'read', rect: place, mask: hide }, READ_MS, { slow: true });
    return Array.isArray(answer?.lines) ? { lines: answer.lines, removed: answer.removed || 0 } : null;
  }

  return {
    start,
    stop,
    acted,
    settled,
    changedSince,
    crop,
    looks,
    read,
    /** Looks away until `resume`, or the task's end: a password about to be typed. (Secure Input coming on does it by itself.) */
    pause() {
      if (paused) return;
      paused = true;
      send({ op: 'pause' });
      changed();
    },
    resume() {
      if (!paused) return;
      paused = false;
      // Seeing again once the helper's first new frame says so.
      if (watching) {
        sight = false;
        since = Infinity;
      }
      send({ op: 'resume' });
      changed();
    },
    /**
     * Events as they come: 'changed' {rects, share, at}, 'moved' {rects, at}, 'still' {for, at, movers}, 'sight' {on, why}, 'stopped' {why}.
     * @returns {() => void}  to stop hearing them
     */
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
      return () => listeners.get(name)?.delete(listener);
    },
    /** Settings: "Watch the screen while working". Off, the stream ends now. On again is also a yes after a Stop in the menu bar. */
    setEnabled(on) {
      if (enabled === !!on) return;
      enabled = !!on;
      stoppedByYou = false;
      if (!enabled) {
        stop();
        close();
      }
      changed();
    },
    /** Jester quitting. */
    quit() {
      enabled = false;
      stop();
      clearTimeout(lingerTimer);
      close();
    },
    /** It's seeing right now. */
    get watching() {
      return canSee();
    },
    /** 'off' | 'missing' | 'not-allowed' | 'stopped-by-you' | 'idle' | 'starting' | 'watching' | 'away' */
    get state() {
      return state();
    }
  };
}
