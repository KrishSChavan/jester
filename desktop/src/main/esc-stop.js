/**
 * Esc pressed twice within a second stops every running task (the user, 2026-12-17): a stop, not push-to-talk.
 *
 * The keys are watched by jester-driver run as a process of its own (`--watch-keys`): a listen-only keyboard tap
 * that changes nothing, holds nothing up, and says nothing but {"event":"escape"} for each plain Esc the user
 * presses. Esc keys Jester posts himself carry his stamp and are never counted (mac.rs users_escape), nor is a held
 * key's repeat.
 *
 * On a Mac the tap needs Input Monitoring. It's asked for just in time: after the first task that runs (so macOS's
 * question doesn't come up in the middle of it, over the app being worked in), or from its Allow… in Settings ›
 * Permissions, with a line first saying plainly why. Refused, there's no tap, and everything else works as before.
 * Whether it's allowed is told by the watcher itself: it starts ("ready") or it can't ("unavailable"). Not allowed,
 * it's looked at again (recheck: the driver's listenAccess, which puts no question) whenever Jester's permissions are
 * read, a task begins, or Settings change: switched on in System Settings at any time, Esc twice works from then on.
 * Just after macOS asks, it's 'not-determined' (the user hasn't answered) until the answer's waited for runs out.
 *
 * Electron and the child process come in as deps, so this runs in tests without them.
 */

import { spawn as spawnChild } from 'node:child_process';
import readline from 'node:readline';

/** Two presses this close together are a stop. */
export const TWICE_MS = 1000;
/** After macOS's question, how often the watcher is tried again, and for how long: it's allowed in System Settings. */
const RETRY_MS = 3000;
const RETRY_FOR_MS = 120000;
/** A watcher that dies is started again after this long, this many times in a row at most. */
const RESTART_MS = 2000;
const RESTARTS = 5;
/** Watching this long before it died, it's started again as if for the first time. */
const STEADY_MS = 60000;
/**
 * Not allowed: how often it's looked at again (macOS's own check, no question), for it being switched on in System
 * Settings › Input Monitoring at any time, not only in the two minutes after macOS asked.
 */
export const RECHECK_MS = 5000;

/** What's said just before macOS asks: why, in plain words. */
export const EXPLAIN = {
  text: 'Esc twice stops a task',
  detail: 'macOS will ask to let Jester see key presses (Input Monitoring). He only watches for the Esc key: press it twice to stop whatever he’s doing. Everything else works without it.'
};

/**
 * Two presses within `within` ms: the second of a pair is a stop, and starts no new pair.
 * @returns {(at:number) => boolean}  a press at `at`; true when it's the second of two
 */
export function doublePress(within = TWICE_MS) {
  let last = -Infinity;
  return (at) => {
    if (at - last <= within && at >= last) {
      last = -Infinity;
      return true;
    }
    last = at;
    return false;
  };
}

/**
 * @param {object} deps
 * @param {string} deps.binary  jester-driver's path
 * @param {(cmd:string, params?:object) => Promise<object>} deps.call  the running driver's (to put macOS's question)
 * @param {() => Promise<boolean>|boolean} deps.onStop  stop every running task; true when one was stopped
 * @param {() => boolean} [deps.enabled]  Esc twice is on (Settings: `escStop`, on unless turned off)
 * @param {() => Promise<boolean>} [deps.asked]  macOS has been asked before, ever (kept with the settings)
 * @param {() => Promise<void>} [deps.markAsked]
 * @param {(words:{text:string, detail:string}) => void} [deps.explain]  shown just before macOS's question
 * @param {() => void} [deps.onChange]  whether it's allowed is newly known
 * @param {Function} [deps.spawn]  node's child_process.spawn
 */
export function createEscStop({
  binary,
  call,
  onStop,
  enabled = () => true,
  asked = async () => false,
  markAsked = async () => undefined,
  explain = () => undefined,
  onChange = () => undefined,
  log = () => undefined,
  spawn = spawnChild,
  now = Date.now,
  later = setTimeout,
  cancelLater = clearTimeout
}) {
  /** 'granted' | 'not-determined' | 'denied', or '' before the watcher's first try. */
  let status = '';
  let child = null;
  let restarts = 0;
  let restartTimer = null;
  let retryTimer = null;
  let retryUntil = 0;
  /** A task has begun with it not allowed and never asked: macOS is asked when the task is over. */
  let askAfterTask = false;
  let asking = false;
  const pressed = doublePress();

  function setStatus(next) {
    if (next === status) return;
    status = next;
    onChange();
  }

  async function notAllowed() {
    setStatus((await Promise.resolve().then(asked).catch(() => false)) ? 'denied' : 'not-determined');
  }

  function press() {
    if (!enabled()) return;
    if (!pressed(now())) return;
    log('Esc pressed twice: stopping');
    Promise.resolve()
      .then(onStop)
      .catch((err) => log('Esc twice couldn’t stop:', err?.message || err));
  }

  /** The watcher, started; resolves with whether it's watching. */
  function watch() {
    if (child) return Promise.resolve(true);
    return new Promise((resolve) => {
      let made;
      try {
        made = spawn(binary, ['--watch-keys'], { stdio: ['pipe', 'pipe', 'ignore'] });
      } catch (err) {
        log('Esc watch couldn’t start:', err?.message || err);
        return resolve(false);
      }
      child = made;
      let ready = false;
      let readyAt = 0;
      let settled = false;
      const settle = (value) => !settled && ((settled = true), resolve(value));
      made.on('error', (err) => {
        log('Esc watch couldn’t start:', err?.message || err);
        settle(false);
      });
      readline.createInterface({ input: made.stdout }).on('line', (line) => {
        let said;
        try {
          said = JSON.parse(line);
        } catch {
          return;
        }
        if (said?.event === 'escape' && ready) press();
        else if (said?.event === 'ready') {
          ready = true;
          readyAt = now();
          stopRetrying();
          setStatus('granted');
          settle(true);
        } else if (said?.event === 'unavailable') {
          log('Esc watch unavailable:', said.why || '');
          // macOS has just asked, and the user hasn't answered yet: not refused.
          if (asking || (retryUntil && now() <= retryUntil)) setStatus('not-determined');
          else void notAllowed();
          settle(false);
        }
      });
      made.on('exit', (code, signal) => {
        if (child === made) child = null;
        settle(false);
        // It was watching and died: started again, a few times. Not allowed, or stopped on purpose: left.
        if (ready && now() - readyAt >= STEADY_MS) restarts = 0;
        if (ready && signal !== 'SIGTERM' && wanted() && restarts < RESTARTS) {
          restarts += 1;
          log('Esc watch ended', signal || code, '— starting it again');
          restartTimer = later(() => {
            restartTimer = null;
            if (wanted()) void watch();
          }, RESTART_MS);
        }
      });
    });
  }

  function unwatch() {
    if (restartTimer) cancelLater(restartTimer);
    restartTimer = null;
    const was = child;
    child = null;
    if (was) {
      try {
        was.kill('SIGTERM');
      } catch {
        // gone already
      }
    }
  }

  const wanted = () => enabled() && status !== 'not-determined' && status !== 'denied';

  function stopRetrying() {
    if (retryTimer) cancelLater(retryTimer);
    retryTimer = null;
  }

  /** Tried again every few seconds after macOS's question, until it's switched on in System Settings or time's up. */
  function retry() {
    stopRetrying();
    if (status === 'granted' || !enabled()) return;
    // No answer that allowed it in the time waited: refused (a recheck still finds it allowed later).
    if (now() > retryUntil) return void notAllowed();
    retryTimer = later(async () => {
      retryTimer = null;
      if (await watch()) return;
      retry();
    }, RETRY_MS);
  }

  let lastCheck = -Infinity;
  let checking = false;
  /**
   * Not allowed: whether it's been allowed since (macOS's check, no question), and watching if it has. At most every
   * RECHECK_MS unless `now`. Resolves with whether it's watching.
   */
  async function recheck({ now: soon = false } = {}) {
    if (!enabled() || child || asking || checking || retryTimer) return !!child;
    if (status !== 'denied' && status !== 'not-determined') return false;
    if (!soon && now() - lastCheck < RECHECK_MS) return false;
    lastCheck = now();
    checking = true;
    try {
      const got = await Promise.resolve()
        .then(() => call('listenAccess', { prompt: false }))
        .catch(() => null);
      if (!got?.granted) return false;
      log('Input Monitoring allowed since: watching for Esc twice');
      return await watch();
    } finally {
      checking = false;
    }
  }

  /** macOS's question, with why first. Resolves with whether it's allowed. */
  async function ask() {
    if (status === 'granted') return true;
    if (asking) return false;
    asking = true;
    try {
      explain(EXPLAIN);
      await Promise.resolve().then(markAsked).catch(() => undefined);
      const got = await call('listenAccess', { prompt: true }).catch(() => null);
      log('Input Monitoring asked for:', got?.granted ? 'allowed' : 'not allowed yet');
      if (await watch()) return true;
      retryUntil = now() + RETRY_FOR_MS;
      retry();
      return false;
    } finally {
      asking = false;
    }
  }

  return {
    /** At startup: watching, when it's on and allowed; what's allowed is learned either way. */
    async start() {
      if (!enabled()) return false;
      return watch();
    },
    /**
     * A task begun or over (assistant.js onBusy). Begun with Esc twice on but not allowed and never asked: macOS is
     * asked once it's over. Begun with it allowed and the watcher gone: started again.
     */
    async busy(on) {
      if (!enabled()) return void unwatch();
      if (on) {
        if (status === 'granted' || status === '') return void watch();
        if (await recheck({ now: true })) return undefined;
        if (!(await Promise.resolve().then(asked).catch(() => true))) askAfterTask = true;
        return undefined;
      }
      if (!askAfterTask) return undefined;
      askAfterTask = false;
      return void ask();
    },
    /**
     * Settings changed: turned off, the watcher goes; on and allowed, it watches. `turnedOn`: the user just turned
     * it on, so macOS is asked if it must be.
     */
    async sync({ turnedOn = false } = {}) {
      if (!enabled()) return void unwatch();
      if (status === 'granted' || status === '') return void watch();
      if (await recheck({ now: true })) return undefined;
      if (turnedOn) return void ask();
      return undefined;
    },
    ask,
    /** Not allowed: looked at again, at most every RECHECK_MS (permissions.js, each time it reads them). */
    recheck: () => void recheck(),
    /** For permissions.js: '' while unknown (not listed). */
    status: () => status,
    get watching() {
      return !!child;
    },
    close() {
      stopRetrying();
      unwatch();
    }
  };
}
