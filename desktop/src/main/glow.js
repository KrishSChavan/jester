/**
 * The border round the Mac's screen while he has the computer: a thin purple glow that fades in as he takes the pointer
 * and keys, and out as he gives them back (the user, 2026-12-24: "show a thin but visible border glow around the mac
 * screen when jester takes over (his purple hue) have it fade in and out. That way I know when he is still in control
 * or not and he enters and exits cleanly").
 *
 * It goes by the turn at the pointer and keys (acting-lock.js `change`), so it's up for everything of his that acts on
 * the computer, and for nothing else: a task, a spoken command, Chrome's agent, Hermes, another app's use of his hands.
 * Not for what he only says, reads or looks up, nor for "show me how" (he points, and they do it), nor for hand
 * gestures, which are theirs. While he waits for an answer it's fainter: nothing moves till they've said.
 *
 * The drawing is native/jester-glow's, a window of its own on every display: his overlay (overlay.js) hides each time
 * he reads an app's controls, and would flicker. The helper is started when it's first needed and let go of once
 * nothing's been done for a while. A Mac's only: on Windows, and without the helper, there's no border and nothing else
 * changes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXE = 'jester-glow';

/** The built helper, or null: inside the app when packaged, else `npm run glow`'s (jester-app.mjs builds it too). */
export function glowPath({ resourcesPath = null, platform = process.platform } = {}) {
  if (platform !== 'darwin') return null;
  const file = resourcesPath ? path.join(resourcesPath, EXE) : path.resolve(here, '../../native/jester-glow/build', EXE);
  return fs.existsSync(file) ? file : null;
}

/** How solid it is: at work, and while he waits for them to answer. */
export const AT_WORK = 1;
export const WAITING = 0.5;
const IN_MS = 350;
const OUT_MS = 600;
/** Between at work and waiting. */
const TURN_MS = 300;
/** A spoken command's one click or key is over before a border could mean anything: it's up for those that take longer. */
export const QUICK_MS = 250;
/** One turn's end is often the next one's start: it goes out once nobody's taken over for this long. */
export const LINGER_MS = 300;
/** Once up, it stays for this long, so a short job is a border that came and went and not a flash. */
export const SHOWN_MIN_MS = 1000;
/** The helper's let go of when nothing's been shown for this long. */
export const IDLE_MS = 3 * 60_000;
/** Started this many times for one turn at most, when it keeps ending by itself. */
const MOST_STARTS = 3;

/**
 * @param {object} deps
 * @param {string|null|(() => string|null)} deps.binary  native/jester-glow's program (glowPath), looked for each time it's started
 * @param {(file:string, args:string[], options:object) => import('node:child_process').ChildProcess} deps.spawnImpl
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {() => number} [deps.now]
 * @param {(fn:Function, ms:number) => any} [deps.later]  setTimeout, for tests
 * @param {(timer:any) => void} [deps.never]
 */
export function createGlow({ binary, spawnImpl, log = () => undefined, now = Date.now, later = setTimeout, never = clearTimeout }) {
  /** Who has the turn, as acting-lock.js last said: {who, hands, stopped}, or null. */
  let turn = null;
  /** He's waiting for an answer. */
  let asking = false;
  /** What the helper was last told: how solid; 0 when it's out. */
  let shown = 0;
  let shownAt = 0;
  let child = null;
  let starts = 0;
  let quit = false;
  let missing = false;
  /** A border about to go up, or to go out, or the helper about to be let go of. */
  const timers = { up: null, out: null, idle: null };
  const clear = (name) => {
    if (timers[name] !== null) never(timers[name]);
    timers[name] = null;
  };
  const set = (name, fn, ms) => {
    clear(name);
    timers[name] = later(() => {
      timers[name] = null;
      fn();
    }, ms);
    timers[name]?.unref?.();
  };

  function start() {
    if (child || quit) return !!child;
    const file = typeof binary === 'function' ? binary() : binary;
    if (!file) {
      if (!missing) log('glow: its helper isn’t built, so there’s no border while he works (npm run glow)');
      missing = true;
      return false;
    }
    missing = false;
    if (starts >= MOST_STARTS) return false;
    let mine;
    try {
      mine = spawnImpl(file, [], { stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (err) {
      starts = MOST_STARTS;
      log('glow: couldn’t start its helper:', err.message);
      return false;
    }
    child = mine;
    starts += 1;
    mine.stdin?.on('error', () => undefined);
    mine.stderr?.on('data', (chunk) => log('glow:', String(chunk).trim().slice(0, 300)));
    let over = false;
    const ended = (why) => {
      if (over) return;
      over = true;
      if (child !== mine) return;
      child = null;
      const up = shown;
      shown = 0;
      log('glow: its helper ended by itself:', why);
      // He still has the computer: it's put back up.
      if (up) settle();
    };
    mine.on('error', (err) => ended(err.message));
    mine.on('exit', (code, signal) => ended(signal || code));
    return true;
  }

  function send(command) {
    if (!child?.stdin?.writable) return false;
    child.stdin.write(`${JSON.stringify(command)}\n`);
    return true;
  }

  /** Nothing needs the helper: its line closed, it fades what's left and ends. */
  function letGo() {
    const ending = child;
    child = null;
    try {
      ending?.stdin?.end();
    } catch {
      // Gone already.
    }
  }

  function up(level) {
    clear('up');
    clear('out');
    clear('idle');
    if (shown === level) return;
    if (!start() || !send({ op: 'show', level, fadeMs: shown ? TURN_MS : IN_MS })) return;
    if (!shown) shownAt = now();
    shown = level;
  }

  function out() {
    clear('out');
    if (!shown) return;
    shown = 0;
    send({ op: 'hide', fadeMs: OUT_MS });
    set('idle', letGo, IDLE_MS);
  }

  /** Up, fainter, or out, as things stand. */
  function settle() {
    if (quit) return;
    const mine = !!turn && turn.hands !== false && !turn.stopped;
    if (mine) {
      const level = asking ? WAITING : AT_WORK;
      if (shown || !turn.quick) return up(level);
      clear('out');
      if (timers.up === null) {
        set('up', () => {
          if (!turn) return;
          turn.quick = false;
          settle();
        }, QUICK_MS);
      }
      return;
    }
    clear('up');
    if (!shown) return;
    // Stopped by them: at once, since it's theirs from that moment. Over by itself: once nothing else has begun.
    if (turn?.stopped) return out();
    if (timers.out === null) set('out', out, Math.max(LINGER_MS, shownAt + SHOWN_MIN_MS - now()));
  }

  return {
    /** Who has the turn now (acting-lock.js `change`); null when nobody has. */
    turn(next) {
      // A helper that kept ending is tried again for the next thing he does.
      if (!turn) starts = 0;
      turn = next ? { ...next, quick: next.who === 'a spoken command' } : null;
      settle();
    },
    /** A question of his is up, or it's been answered. */
    asking(on) {
      asking = on === true;
      settle();
    },
    /** Jester quitting: faded out, and its helper ended. */
    stop() {
      quit = true;
      for (const name of Object.keys(timers)) clear(name);
      shown = 0;
      letGo();
    },
    get level() {
      return shown;
    }
  };
}
