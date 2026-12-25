/**
 * One thing at a time moves the pointer or types (the user, 2026-12-17, after Freefall's safety/acting.py): his own
 * tasks (assistant.js), another app's or Hermes's use_computer (mcp/tools.js), the Chrome extension's agent while
 * it's driving Chrome for him (assistant.js elsewhere), and a spoken command's own clicks and keys (voice-runner.js,
 * through actingDriver). A second one waits its turn, behind the others in the order they came, and the pill says so;
 * the turn is given up when its work is done, fails, throws or is stopped.
 *
 * All of them are in this one process, so this is a lock in memory, not a file's: if the app goes, so does the lock.
 * What's done inside a turn is the holder's, however deep (AsyncLocalStorage): his task moving a window through a
 * spoken command's hands is still his task, and doesn't wait on itself.
 *
 * A holder that never lets go is let go of anyway: a few seconds after its task was stopped (STOPPED_GRACE_MS), or
 * after HOLD_MOST_MS whatever it's doing. What it does after that waits its turn like anything else.
 *
 * The user's own come first (`first`): his task, and a spoken command's hands, wait ahead of another app's or Hermes's
 * (`outside`), which wait behind them however long they've waited. A spoken command is one turn from its first click
 * or key to its end (scope), so nothing else acts between its steps; Stop (stopCommands) ends its wait, and what's
 * left of it. One that had to wait checks again what it checked before it waited (actingDriver): it was said for the
 * screen as it was then.
 *
 * Whoever has the turn has the computer, so this is also what the border round the screen goes by (`change`, glow.js).
 * A spoken command that's still only bringing an app to the front hasn't the turn yet, and nothing waits for it, but it
 * is shown as at work too (begin).
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/** What the pill says while something waits its turn. */
export const WAITING_LINE = 'Waiting for the other task to finish…';
/**
 * Another app's or Hermes's task, given up for one of the user's own that came first (assistant.js begin): what its
 * caller is told, and how mcp/tools.js knows to wait its turn and try once more.
 */
export const YOURS_FIRST = 'You’d started something of your own on the computer, so this wasn’t done. Try again once that’s finished.';
/**
 * The longest any one holder keeps the turn, stuck or not: longer than any task of his runs, which is fifteen minutes
 * of work (agent/loop.js) and however long its questions waited.
 */
export const HOLD_MOST_MS = 30 * 60_000;
/** How long a holder whose task was stopped has to let go before it's let go of. */
export const STOPPED_GRACE_MS = 15_000;
/**
 * The driver's commands that move the pointer, click, scroll or type. Reading the screen, which app is in front,
 * and the media keys (the volume, a song skipped) aren't: those are quick, and nothing waits for them.
 */
export const ACTING_OPS = Object.freeze(new Set(['click', 'clickBehind', 'move', 'drag', 'scroll', 'key', 'keyBehind', 'text', 'textBehind', 'act', 'button', 'menu', 'menuBar', 'shortcut', 'placeWindow', 'selectMany', 'minimizeWindows', 'hideApp']));

const stopped = () => Object.assign(new Error('Stopped while it waited its turn'), { name: 'AbortError' });
/** A context's own turn: the turn itself, or the one a spoken command's scope has taken (null till its first act). */
const turnOf = (store) => (store?.scope ? store.turn : store) || null;

/**
 * @param {object} [deps]
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {(waiting:{who:string, holder:string}) => void} [deps.notify]  something began waiting, and has no line of
 *   its own to show for it (onWait): main.js's toast
 * @param {(now:{who:string, hands:boolean, stopped:boolean}|null) => void} [deps.change]  who has the turn now, each time
 *   that changes, and as it's stopped; null when nobody has. hands: false for a task that only shows and touches nothing
 * @param {number} [deps.holdMostMs]
 * @param {number} [deps.stoppedGraceMs]
 */
export function createActingLock({ log = () => undefined, notify = () => undefined, change = () => undefined, holdMostMs = HOLD_MOST_MS, stoppedGraceMs = STOPPED_GRACE_MS } = {}) {
  const context = new AsyncLocalStorage();
  /** The turn being had: {id, who, since, timer}, or null. */
  let holder = null;
  /** Those waiting, first come first, the user's own ahead of the rest: {who, first, take}. */
  const queue = [];
  let turns = 0;
  const hooks = { log, notify, change };
  /** The spoken commands going on (scope), for Stop to end. */
  const scopes = new Set();
  /** Stops a spoken command's clicks and keys that wait outside any scope; made anew after each Stop. */
  let loose = new AbortController();

  /** Said to whoever shows it; what they make of it is never the turn's trouble. */
  function changed(now) {
    const begun = holder ? null : [...scopes].find((store) => store.begun && !store.controller.signal.aborted);
    try {
      hooks.change(now || (holder ? { who: holder.who, hands: holder.hands, stopped: holder.stopped } : begun ? { who: begun.who, hands: true, stopped: false } : null));
    } catch (err) {
      hooks.log('acting: couldn’t show who has the turn:', err?.message || err);
    }
  }

  function letGo(turn, why = '') {
    if (holder !== turn) return;
    clearTimeout(turn.timer);
    clearTimeout(turn.grace);
    turn.cleanup?.();
    holder = null;
    if (why) hooks.log(`acting: ${turn.who}’s turn let go of: ${why}`);
    while (!holder && queue.length) queue.shift().take();
    // One that waited has it now: that was said as it took it.
    if (!holder) changed();
  }

  function take(who, signal, { outside = false, hands = true } = {}) {
    const turn = { id: (turns += 1), who, outside, hands, stopped: false, since: Date.now(), timer: null, grace: null };
    turn.timer = setTimeout(() => letGo(turn, `still held after ${Math.round(holdMostMs / 60_000)} minutes`), holdMostMs);
    turn.timer.unref?.();
    if (signal) {
      // Its task stopped: a moment to let go itself, then it's let go of.
      const ended = () => {
        if (holder !== turn || turn.grace) return;
        turn.stopped = true;
        changed();
        turn.grace = setTimeout(() => letGo(turn, 'its task was stopped and it didn’t let go'), stoppedGraceMs);
        turn.grace.unref?.();
      };
      if (signal.aborted) ended();
      else {
        signal.addEventListener('abort', ended, { once: true });
        turn.cleanup = () => signal.removeEventListener('abort', ended);
      }
    }
    holder = turn;
    changed();
    return turn;
  }

  /** A turn taken by someone whose work may be only words (`hands: false`) has touched the computer after all. */
  function touches(turn) {
    if (turn.hands || turn !== holder) return;
    turn.hands = true;
    changed();
  }

  /** Waits for the turn: the turn, once it's this one's. Rejects when `signal` stops it first, or `maxWaitMs` runs out. */
  function acquire(who, { signal, onWait, maxWaitMs, first = false, outside = false, hands = true } = {}) {
    if (signal?.aborted) return Promise.reject(stopped());
    if (!holder && !queue.length) return Promise.resolve(take(who, signal, { outside, hands }));
    return new Promise((resolve, reject) => {
      let timer = null;
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', gaveUp);
        const at = queue.indexOf(waiting);
        if (at >= 0) queue.splice(at, 1);
      };
      const waiting = {
        who,
        first,
        take: () => {
          done();
          resolve(take(who, signal, { outside, hands }));
        }
      };
      const gaveUp = () => {
        done();
        reject(stopped());
      };
      // The user's own go ahead of anyone else's waiting, behind the user's own that came before them.
      const behind = first ? queue.findIndex((one) => !one.first) : -1;
      if (behind >= 0) queue.splice(behind, 0, waiting);
      else queue.push(waiting);
      signal?.addEventListener('abort', gaveUp, { once: true });
      if (Number.isFinite(maxWaitMs)) {
        timer = setTimeout(() => {
          done();
          hooks.log(`acting: ${who} gave up waiting for ${holder?.who || 'the other task'}`);
          reject(Object.assign(new Error('The computer was busy with another task'), { code: 'busy' }));
        }, Math.max(0, maxWaitMs));
        timer.unref?.();
      }
      const ahead = holder?.who || queue[0]?.who || 'another task';
      hooks.log(`acting: ${who} waits for ${ahead} to finish`);
      try {
        if (onWait) onWait({ who, holder: ahead });
        else hooks.notify({ who, holder: ahead });
      } catch (err) {
        hooks.log('acting: couldn’t show the wait:', err?.message || err);
      }
    });
  }

  return {
    /**
     * `work`, with the turn: begun once it's this one's, and the turn given up as it ends however it ends. Inside a
     * turn already (work of the holder's), it's done at once. Rejects (AbortError) when `signal` stops it while it
     * waits, or (code 'busy') when `maxWaitMs` runs out first.
     * @template T
     * @param {string} who  in plain words, for the log: "your task", "Hermes"
     * @param {() => Promise<T>|T} work
     * @param {{signal?:AbortSignal, onWait?:(waiting:{who:string, holder:string}) => void, maxWaitMs?:number, first?:boolean, outside?:boolean, hands?:boolean}} [options]
     *   first: the user's own, waiting ahead of anyone else's; outside: another app's or Hermes's (`outside`); hands:
     *   false when it only shows, or may turn out to be only a search or a text: `change` says it has hands once work
     *   within it takes the turn as its own, or acts
     * @returns {Promise<T>}
     */
    async run(who, work, options = {}) {
      const mine = turnOf(context.getStore());
      if (mine && mine === holder) {
        if (options.hands !== false) touches(mine);
        // A task of his begun by another app, in its turn: Stop stops the task, and whose turn it is says so then.
        const { signal } = options;
        const ended = () => {
          if (holder !== mine || mine.stopped) return;
          mine.stopped = true;
          changed();
        };
        if (signal?.aborted) ended();
        else signal?.addEventListener('abort', ended, { once: true });
        try {
          return await work();
        } finally {
          signal?.removeEventListener('abort', ended);
        }
      }
      const turn = await acquire(who, options);
      try {
        return await context.run(turn, work);
      } finally {
        letGo(turn);
      }
    },
    /**
     * A spoken command, from its first click or key to its end, as one turn: taken (behind whatever is at work) by
     * the first of them that acts (act), and given up as it ends. Inside a turn already, it's the holder's.
     * @template T
     * @param {string} who
     * @param {() => Promise<T>|T} work
     * @returns {Promise<T>}
     */
    async scope(who, work) {
      const mine = turnOf(context.getStore());
      if (mine && mine === holder) return work();
      const store = { scope: true, who, turn: null, begun: false, controller: new AbortController() };
      scopes.add(store);
      try {
        return await context.run(store, work);
      } finally {
        scopes.delete(store);
        if (store.turn && store.turn === holder) letGo(store.turn);
        else if (store.begun && !holder) changed();
      }
    },
    /**
     * One click, key or pointer move of a spoken command's (actingDriver): `work({waited})` with the turn. In a scope,
     * the first takes the turn for the rest of the scope; outside one, it has the turn for itself. `waited`: something
     * else was at work when it came, so what was checked before it may no longer be so. Rejects (AbortError) once
     * Stop has ended the command (stopCommands), or (code 'busy') when `maxWaitMs` runs out first.
     * @template T
     * @param {string} who
     * @param {(how:{waited:boolean}) => Promise<T>|T} work
     * @param {{maxWaitMs?:number}} [options]
     * @returns {Promise<T>}
     */
    async act(who, work, { maxWaitMs } = {}) {
      const store = context.getStore();
      if (store?.scope) {
        if (store.controller.signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
        if (store.turn && store.turn === holder) {
          touches(store.turn);
          return work({ waited: false });
        }
        // Let go of while it went on (stuck too long): it waits again, behind whatever came since.
        const waited = !!holder || queue.length > 0;
        store.turn = await acquire(store.who || who, { signal: store.controller.signal, maxWaitMs, first: true });
        return work({ waited });
      }
      const mine = turnOf(store);
      if (mine && mine === holder) {
        touches(mine);
        return work({ waited: false });
      }
      const waited = !!holder || queue.length > 0;
      const turn = await acquire(who, { signal: loose.signal, maxWaitMs, first: true });
      try {
        return await context.run(turn, () => work({ waited }));
      } finally {
        letGo(turn);
      }
    },
    /**
     * A spoken command starting on something it will go on to work (an app it's bringing to the front): shown as at
     * work from now till it ends (`change`), while nothing else has the turn. Only shown: it takes no turn, so nothing
     * waits behind an app that's slow to open. Of work inside a turn, it's nothing: that's shown as its holder has it.
     */
    begin() {
      const store = context.getStore();
      if (!store?.scope) return;
      if (store.turn && store.turn === holder) return touches(store.turn);
      if (store.begun) return;
      store.begun = true;
      if (!holder) changed();
    },
    /**
     * What's left of a spoken command only reads (the web, their texts): not shown as at work, till it acts again. Its
     * turn stays its own: another app let in then would call off what they're waiting to hear.
     */
    rest() {
      const store = context.getStore();
      if (!store?.scope) return;
      const { begun } = store;
      store.begun = false;
      if (store.turn && store.turn === holder) {
        if (!store.turn.hands) return;
        store.turn.hands = false;
        changed();
      } else if (begun && !holder) changed();
    },
    /**
     * Stop, for the spoken commands: every one waiting its turn gives up, and one at work does nothing more and gives
     * the turn up now. His tasks are stopped their own way (assistant.js cancel).
     * @param {{butMine?:boolean}} [options]  butMine: said by a command that's taking over (voice-runner.js), which
     *   goes on itself. Until 2026-12-24 it ended that one too, and "scroll down" over a task at work only stopped it
     * @returns {number} how many it ended
     */
    stopCommands({ butMine = false } = {}) {
      let ended = 0;
      const mine = butMine ? context.getStore() : null;
      for (const store of scopes) {
        if (store === mine || store.controller.signal.aborted) continue;
        store.controller.abort();
        ended += 1;
        if (store.turn) letGo(store.turn, 'stopped');
        else if (store.begun && !holder) {
          changed({ who: store.who, hands: true, stopped: true });
          changed();
        }
      }
      const waiting = queue.length;
      loose.abort();
      loose = new AbortController();
      ended += waiting - queue.length;
      if (ended) hooks.log(`acting: Stop ended ${ended} spoken command${ended === 1 ? '' : 's'}`);
      return ended;
    },
    /** Whether the work calling this has the turn. */
    get mine() {
      const turn = turnOf(context.getStore());
      return !!turn && turn === holder;
    },
    /** Whether the work calling this has the turn as another app or Hermes (run's `outside`): not the user's own. */
    get outside() {
      const turn = turnOf(context.getStore());
      return !!turn && turn === holder && turn.outside === true;
    },
    /** Who has the turn, and how many wait: for the log and tests. */
    get state() {
      return { holder: holder?.who || '', waiting: queue.length };
    },
    /** Where waits are told, once main.js has somewhere to show them. */
    configure({ log: logTo, notify: notifyTo, change: changeTo } = {}) {
      if (typeof logTo === 'function') hooks.log = logTo;
      if (typeof notifyTo === 'function') hooks.notify = notifyTo;
      if (typeof changeTo === 'function') hooks.change = changeTo;
    }
  };
}

/** The one for this process: every one of his hands goes through it. */
export const actingLock = createActingLock();

/** Return or Enter: what sends a message or a form, wherever the focus is. */
const SENDS = /^(?:return|enter|kp_?enter|numpad_?enter)$/i;
/** Text fields a secure-input app may have the focus in without being a password field (voice-runner.js focusMayTake). */
const AX_TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField']);
const refused = (text) => Object.assign(new Error(text), { code: 'stale' });

/**
 * What a spoken command checked before it waited, checked again now its turn has come: while it waited, another task
 * worked the screen. Its words are never typed into a password field that task left the focus in (voice-runner.js
 * focusMayTake), and Return, which could send whatever that task wrote, isn't pressed on the strength of a screen
 * that's gone. Null when it may go ahead.
 */
async function stillSo(driver, op, params = {}) {
  if (op === 'text' || op === 'textBehind') {
    try {
      const focused = await driver.call('focused');
      const secure = focused?.element?.secure === true || (focused?.secureInput === true && !AX_TEXT_ROLES.has(focused?.element?.role));
      return secure ? refused('a password field has the keyboard focus now, so nothing was typed') : null;
    } catch (err) {
      if (/nothing has the keyboard focus/.test(err?.message)) return null;
      return refused('another task was at work, and I couldn’t tell what has the keyboard focus now, so nothing was typed');
    }
  }
  if ((op === 'key' || op === 'keyBehind') && SENDS.test(String(params?.key ?? ''))) {
    return refused('another task was at work when you said it, and what’s in front may have changed, so Return wasn’t pressed. Say it again if you still want it');
  }
  return null;
}

/**
 * A driver whose clicks, keys and pointer moves wait their turn (ACTING_OPS); everything else goes straight through.
 * For a spoken command's own hands (voice-runner.js): a click it makes while another task is at work waits for that
 * task, and gives up after `maxWaitMs`; Stop ends the wait (stopCommands). Within a command (main.js runs each in a
 * scope), the first that acts takes the turn for the rest of it. One that had to wait checks again first (stillSo).
 * @param {{call:Function}} driver
 */
export function actingDriver(driver, { lock = actingLock, who = 'a spoken command', ops = ACTING_OPS, maxWaitMs = 120_000 } = {}) {
  return {
    ...driver,
    /** Begun on what's in front, before anything's pressed; and done with it, the rest being only reading (begin, rest). */
    begins: () => lock.begin(),
    rests: () => lock.rest(),
    call: (op, ...rest) => (ops.has(op)
      ? lock.act(who, async ({ waited }) => {
        const no = waited ? await stillSo(driver, op, rest[0]) : null;
        if (no) throw no;
        return driver.call(op, ...rest);
      }, { maxWaitMs })
      : driver.call(op, ...rest))
  };
}
