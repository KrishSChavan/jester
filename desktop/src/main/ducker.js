/**
 * Other apps' sound, turned down while he talks and while he's hearing you, and given back after (the user,
 * 2026-12-16: "When audio is playing and jester speaks make him lower the audio of all media until he is done
 * speaking. Also make him better at hearing my voice through the audio that is playing.").
 *
 * The turning down is native/jester-ducker's: a Core Audio process tap over every app but Jester, played back out
 * quieter, so Spotify, a film in Safari, a video in Chrome and IINA all go down together and his own voice doesn't.
 * It needs macOS's "System Audio Recording Only" permission (their choice, 2026-12-16, over turning the Mac's volume
 * down, which would turn him down too): asked the first time it's needed, as their other permissions are, and until
 * it's given, or if it's refused, Spotify's and Music's own volume is turned down instead (now-playing.js).
 *
 * Why, each a `hold` with how deep and for how long: his voice playing ('voice'), the computer's own voice when his
 * isn't there ('system'), and a turn of the conversation ('turn': his name heard, what's said after, his thinking,
 * the listening on for a follow-up). Every hold has an end, so one whose end is never heard lets go by itself. Nothing
 * is turned down while nothing else is playing: no tap, no purple dot, no cost.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXE = 'jester-ducker';

/** The built helper, or null: inside the app when packaged, else `npm run ducker`'s (jester-app.mjs builds it too). */
export function duckerPath({ resourcesPath = null, platform = process.platform } = {}) {
  if (platform !== 'darwin') return null;
  const file = resourcesPath ? path.join(resourcesPath, EXE) : path.resolve(here, '../../native/jester-ducker/build', EXE);
  return fs.existsSync(file) ? file : null;
}

/** How deep: a gain, 1 for as it was. Hearing someone over a film needs about 20 dB (measured 2026-12-16). */
export const DUCK_LEVELS = Object.freeze({
  /** While he's hearing you: deep enough that the end of what you say is heard as an end over a film's dialogue. */
  hearing: 0.08,
  /** While he speaks or thinks: low enough to hear him over the music, not gone. */
  speaking: 0.2,
  /** Listening on after he's spoken, for a follow-up: a dip, not a hush. */
  waiting: 0.4
});
/** A fade down: quick, so his first word is heard over the music. */
const DOWN_MS = 150;
/** A fade back up: slow enough not to jolt. */
const UP_MS = 700;
/** After the last hold's end, this long before the sound comes back: the gap between two of his lines isn't an end. */
export const TAIL_MS = 900;
/** Spotify's or Music's own volume, when that's the way: theirs times this. */
const FALLBACK_SHARE = 0.3;
/** Read back within this many steps of what it was set to, it's still as he left it. */
const SAME_WITHIN = 2;
/** The helper's answers are waited on this long, at most. */
const ANSWER_MS = 4000;
const RESTART_MS = 3000;
const MAX_RESTARTS = 5;

/**
 * @param {object} deps
 * @param {string|null} deps.binary  native/jester-ducker's program, or null (not a Mac, or not built)
 * @param {(file:string, args:string[], options:object) => import('node:child_process').ChildProcess} deps.spawnImpl
 * @param {() => number[]} [deps.pids]  Jester's own processes, never turned down
 * @param {{now:() => Promise<any>, do:(action:string, options:object) => Promise<any>}|null} [deps.media]  Spotify's and Music's volume (now-playing.js)
 * @param {{load:() => any, save:(value:any) => void}|null} [deps.keep]  where Spotify's own volume, while it's turned down, is
 *   kept: a Jester that crashed then puts it back the next time he starts
 * @param {((app:string, volume:number) => void)|null} [deps.restoreSync]  sets it back at once, for quitting, when nothing can be waited on
 * @param {(playing:boolean) => void} [deps.onPlaying]  other apps started or stopped making sound
 * @param {() => void} [deps.onChange]  the permission's answer changed
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {() => number} [deps.now]
 */
export function createDucker({ binary, spawnImpl, pids = () => [process.pid], media = null, keep = null, restoreSync = null, onPlaying = () => undefined, onChange = () => undefined, log = () => undefined, now = Date.now }) {
  /** Why it's down: name → {gain, until}. */
  const holds = new Map();
  let enabled = true;
  let child = null;
  let restarts = 0;
  let buffered = '';
  /** It has said something since it was started: sound's set up, which takes it 2.7 s (2026-12-25). */
  let up = false;
  /** 'granted', 'denied', 'unknown', or 'missing' with no helper. */
  let permission = binary ? 'unknown' : 'missing';
  let asked = false;
  /** Other apps making sound, as the helper last said. */
  let playing = false;
  /** The gain the helper was last told; 1 when it's not down. */
  let applied = 1;
  let timer = null;
  /** Spotify's or Music's volume as it was, while it's turned down instead: {app, was, set}. */
  let fallback = null;
  let fallbackBusy = Promise.resolve();
  const waiters = [];
  let asks = 0;

  function start() {
    if (!binary || child) return;
    let started;
    try {
      started = spawnImpl(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      log('ducking: couldn’t start its helper:', err.message);
      permission = 'missing';
      return;
    }
    child = started;
    up = false;
    started.stdout?.setEncoding?.('utf8');
    started.stdout?.on('data', (chunk) => {
      buffered += chunk;
      let at;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, at).trim();
        buffered = buffered.slice(at + 1);
        if (line) heard(line);
      }
    });
    started.stderr?.on('data', (chunk) => log('ducking:', String(chunk).trim().slice(0, 300)));
    started.stdin?.on('error', () => undefined);
    started.on('error', (err) => log('ducking: its helper failed:', err.message));
    started.on('exit', (code, signal) => {
      if (child !== started) return;
      child = null;
      buffered = '';
      applied = 1;
      for (const waiter of waiters.splice(0)) waiter.resolve(null);
      // Nobody now says what's playing: until it's back, nothing is (its tap went with it, so nothing's down either).
      if (playing) {
        playing = false;
        onPlaying(false);
      }
      if (!enabled || restarts >= MAX_RESTARTS) return;
      restarts += 1;
      log(`ducking: its helper ended (${signal || code}); starting it again`);
      setTimeout(() => {
        if (!enabled || child) return;
        start();
        send({ op: 'status' });
        settle();
      }, RESTART_MS).unref?.();
    });
    send({ op: 'status' });
  }

  function send(command) {
    if (!child?.stdin?.writable) return false;
    child.stdin.write(`${JSON.stringify(command)}\n`);
    return true;
  }

  /** The answer to the request numbered `id` (the helper says it back), or null. */
  function answer(id) {
    return new Promise((resolve) => {
      const waiter = { id, resolve };
      waiters.push(waiter);
      setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        resolve(null);
      }, ANSWER_MS).unref?.();
    });
  }

  function heard(line) {
    let said;
    try {
      said = JSON.parse(line);
    } catch {
      return;
    }
    up = true;
    // Only the answer to a request is its answer: an error the helper says by itself (the output moved) isn't.
    const waiter = said.id !== undefined && said.id !== null ? waiters.find((each) => each.id === said.id) : null;
    if (waiter) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(said);
    } else if (said.t === 'ducked' && !(enabled && wanted() < 1)) {
      // Down, after all, for a request given up on (no answer in time): back up, since nothing wants it down now.
      applied = 1;
      send({ op: 'release', fadeMs: UP_MS });
    } else if (said.t === 'ducked') {
      applied = said.gain;
    }
    if (said.permission && said.permission !== permission) {
      permission = said.permission;
      log('ducking: macOS says', permission === 'granted' ? 'he may turn other apps down' : permission === 'denied' ? 'he may not turn other apps down, so only Spotify and Music are' : 'nothing yet about turning other apps down');
      onChange();
      if (permission === 'granted' && fallback) void settle();
    }
    if (typeof said.playing === 'boolean' || said.t === 'playing') {
      const on = said.t === 'playing' ? said.on === true : said.playing === true;
      if (on !== playing) {
        playing = on;
        onPlaying(on);
        if (on) void settle();
      }
    }
    if (said.t === 'error' && said.detail) log('ducking:', String(said.detail).slice(0, 300));
    if (said.t === 'error' && said.need === 'permission') applied = 1;
  }

  /** How far down it should be now: the deepest hold that's still on, or 1. */
  function wanted() {
    const at = now();
    let gain = 1;
    for (const [name, hold] of holds) {
      if (hold.until <= at) holds.delete(name);
      else gain = Math.min(gain, hold.gain);
    }
    return gain;
  }

  /** The next time a hold ends, to look again then. */
  function nextEnd() {
    clearTimeout(timer);
    timer = null;
    let soonest = Infinity;
    for (const hold of holds.values()) soonest = Math.min(soonest, hold.until);
    if (Number.isFinite(soonest)) {
      timer = setTimeout(() => void settle(), Math.max(10, soonest - now()));
      timer.unref?.();
    }
  }

  /** Down, up, or as it is, as the holds and what's playing say. */
  async function settle() {
    nextEnd();
    const gain = enabled ? wanted() : 1;
    // Without the helper nothing says whether something's playing: Spotify's or Music's own check (turnDownInstead) does.
    const down = gain < 1 && (playing || !child || applied < 1 || !!fallback);
    if (!down) {
      if (applied < 1) {
        applied = 1;
        send({ op: 'release', fadeMs: UP_MS });
      }
      if (fallback) await giveBack();
      return;
    }
    if (permission === 'granted' && child) {
      if (fallback) await giveBack();
      if (Math.abs(applied - gain) < 0.001) return;
      applied = gain;
      // Waited on before it's asked: its answer can't then come before anyone's listening for it.
      asks += 1;
      const answered = answer(asks);
      send({ op: 'duck', id: asks, gain, fadeMs: DOWN_MS, exclude: ['com.jester.desktop'], pids: pidsNow() });
      const said = await answered;
      if (said?.t === 'error') {
        applied = 1;
        if (said.need !== 'permission') log('ducking: couldn’t turn other apps down:', said.detail || 'no answer');
        return void (await turnDownInstead());
      }
      return;
    }
    // Not allowed yet: asked, once, the first time it's needed (the user's just-in-time rule), and meanwhile, or if
    // it's refused, Spotify or Music is turned down by its own volume.
    if (permission === 'unknown' && child && !asked) {
      asked = true;
      log('ducking: asking macOS whether he may turn other apps down (System Audio Recording)');
      send({ op: 'ask' });
    }
    await turnDownInstead();
  }

  const pidsNow = () => {
    try {
      return [...new Set([process.pid, ...pids()].filter((pid) => Number.isInteger(pid) && pid > 0))];
    } catch {
      return [process.pid];
    }
  };

  /** Spotify's or Music's volume, turned down while nothing else can be: only what's playing, and only once. */
  function turnDownInstead() {
    fallbackBusy = fallbackBusy.then(async () => {
      if (!media || fallback || !(enabled && wanted() < 1)) return;
      const playingNow = await media.now().catch(() => null);
      if (!playingNow || playingNow.state !== 'playing' || !Number.isFinite(playingNow.volume) || playingNow.volume <= 0) return;
      const set = Math.max(1, Math.round(playingNow.volume * FALLBACK_SHARE));
      fallback = { app: playingNow.app, was: playingNow.volume, set };
      keep?.save(fallback);
      const done = await media.do('volume', { value: set, app: playingNow.app }).catch(() => null);
      if (!done?.ok) {
        fallback = null;
        keep?.save(null);
      } else if (Number.isFinite(done.media?.volume)) {
        // As the app reads it back: Spotify says one less than it was set to.
        fallback.set = done.media.volume;
        keep?.save(fallback);
      }
      // Over by the time it was down: given back now.
      if (fallback && !(enabled && wanted() < 1)) await giveBackNow();
    });
    return fallbackBusy;
  }

  function giveBack() {
    fallbackBusy = fallbackBusy.then(giveBackNow);
    return fallbackBusy;
  }

  /** Its volume back as it was: unless it's been changed meanwhile (by them, or "turn it down"), which is theirs. */
  async function giveBackNow() {
    const was = fallback;
    fallback = null;
    if (!was) return;
    keep?.save(null);
    await putBack(was);
  }

  /** `was`'s volume back, unless it's been changed since (a step or two either way is the app's own rounding). */
  async function putBack(was) {
    const after = await media?.now().catch(() => null);
    if (!after || after.app !== was.app || !Number.isFinite(after.volume) || Math.abs(after.volume - was.set) > SAME_WITHIN) return;
    await media.do('volume', { value: was.was, app: was.app }).catch(() => null);
  }

  // Left down by a Jester that crashed: given back now.
  try {
    const left = keep?.load();
    if (left && typeof left.app === 'string' && Number.isFinite(left.was) && Number.isFinite(left.set)) {
      keep.save(null);
      fallbackBusy = fallbackBusy.then(() => putBack(left));
    }
  } catch {
    // Nothing kept.
  }

  start();

  return {
    /**
     * Turned down for `name`, as deep as `gain`, until `ms` from now (another hold of the same name replaces it).
     * @param {string} name
     * @param {{gain?:number, ms?:number}} [options]
     */
    hold(name, { gain = DUCK_LEVELS.speaking, ms = 60000 } = {}) {
      holds.set(name, { gain: Math.max(0, Math.min(1, gain)), until: now() + Math.max(0, ms) });
      void settle();
    },
    /** `name`'s hold ends, after `tailMs`, so a hold that follows at once is no dip back up. */
    drop(name, { tailMs = TAIL_MS } = {}) {
      const hold = holds.get(name);
      if (!hold) return;
      hold.until = Math.min(hold.until, now() + Math.max(0, tailMs));
      void settle();
    },
    /** Settings: "Turn other sound down while he talks". Off, everything's given back. */
    setEnabled(on) {
      if (enabled === !!on) return;
      enabled = !!on;
      if (enabled) {
        restarts = 0;
        start();
      }
      void settle();
    },
    /** Asks macOS now (a button in Settings), rather than the first time it's needed. */
    ask() {
      if (!child || permission === 'granted') return false;
      asked = true;
      return send({ op: 'ask' });
    },
    /**
     * The Mac's own volume, read or changed by the helper, which has sound set up already: a program that hasn't takes
     * 2.5 s over it on the user's Mac (2026-12-25). Null when it can't (not running, still starting, or an older one):
     * done another way, so never asked of one that might do it late, and move the volume twice.
     * @param {{to?:number, by?:number, mute?:'on'|'off'|'toggle'}} [change]
     * @returns {Promise<{level:number|null, muted:boolean|null}|null>}
     */
    async volume(change = {}) {
      if (!child || !up) return null;
      asks += 1;
      const answered = answer(asks);
      if (!send({ op: 'volume', id: asks, ...change })) return null;
      const said = await answered;
      if (said?.t !== 'volume') return null;
      return { level: Number.isFinite(said.level) ? said.level : null, muted: typeof said.muted === 'boolean' ? said.muted : null };
    },
    get permission() {
      return permission;
    },
    /** Other apps are making sound. */
    get playing() {
      return playing;
    },
    /** Turned down now, by either way. */
    get ducked() {
      return applied < 1 || !!fallback;
    },
    /** Everything given back, and the helper ended: Jester quitting. */
    async stop() {
      enabled = false;
      holds.clear();
      clearTimeout(timer);
      // Quitting won't wait on an osascript or two: Spotify's volume goes back now, as it was.
      if (fallback && restoreSync) {
        const was = fallback;
        fallback = null;
        try {
          restoreSync(was.app, was.was);
          keep?.save(null);
        } catch (err) {
          log('ducking: couldn’t put the music’s volume back:', err.message);
          fallback = was;
        }
      }
      await settle().catch(() => undefined);
      const ending = child;
      child = null;
      try {
        ending?.stdin?.end();
      } catch {
        // Gone already.
      }
    }
  };
}
