/**
 * One of the things that makes his voice, from the main process's side: a service in a process of its own
 * (service.js, Kokoro; phonon-service.js, Phonon) that's sent lines and sends back their sound. Both are the same to
 * whoever has them say something: `sound`, `warm`, `stop`, `state`, `loaded` (kokoro.js, phonon.js, and engines.js,
 * which is both).
 */

import { createParts } from './parts.js';

const IDLE_MS = 3 * 60 * 1000;
/** A line is a sentence or so, and takes well under a second: one that takes this long never will. */
const LINE_MS = 15000;
/** After this many loads in a row came to nothing, it's left alone for REST_MS: the computer's voice does meanwhile. */
const FAILURES = 2;
const REST_MS = 10 * 60 * 1000;

/**
 * @param {object} deps
 * @param {string} deps.name  what it's called, for the log
 * @param {string} deps.service  the service's file
 * @param {(file:string) => {postMessage:Function, on:Function, kill:Function, stderr?:any}} deps.fork  starts it
 * @param {(named:string|undefined) => {for:string, message:object}} deps.start  what's loaded for a voice: `for`, one
 *   thing at a time (Kokoro's accent), and what the service is told
 * @param {(named:string|undefined, options:{tight:boolean, speed:number, stream:boolean}) => object} deps.say  what goes with a line in that voice
 * @param {() => string} [deps.voice]  the voice Settings names (voices.js)
 * @param {() => boolean} deps.installed
 * @param {number|null} [deps.idleMs]  how long it's kept without a line; null, for good
 */
export function startEngine({ name, service: file, fork, start, say, voice = () => undefined, installed, idleMs = IDLE_MS, lineMs = LINE_MS, log = () => undefined, now = Date.now }) {
  let service = null;
  /** What it's loaded for (`start`). */
  let loadedFor = null;
  let idleTimer = null;
  let lines = 0;
  let failures = 0;
  let restingUntil = 0;
  /** Lines asked for and not yet made: id → {resolve, reject, limit}. */
  const waiting = new Map();

  const settle = (id, how, value) => {
    const line = waiting.get(id);
    if (!line) return;
    // A part of it: there's more to come, and it's waited for still.
    if (how === 'part') return void line.part(value);
    waiting.delete(id);
    clearTimeout(line.limit);
    line[how](value);
  };

  function unload(why = '') {
    clearTimeout(idleTimer);
    const child = service;
    service = null;
    loadedFor = null;
    for (const id of [...waiting.keys()]) settle(id, 'reject', new Error(why || 'The voice was let go'));
    child?.kill();
  }

  function rest() {
    clearTimeout(idleTimer);
    if (idleMs === null || idleMs === Infinity) return;
    idleTimer = setTimeout(() => {
      if (waiting.size) return rest();
      log(`voice: let go after ${Math.round(idleMs / 60000)} idle minutes`);
      unload();
    }, idleMs);
    idleTimer.unref?.();
  }

  /** `named`: a line's own voice (a server's, made here: cloud-link.js), rather than the one Settings names. */
  function load(named = voice()) {
    const wanted = start(named);
    // Another accent of Kokoro's is another pronunciation list: it's loaded afresh, once nothing's being made.
    if (service && loadedFor !== wanted.for && !waiting.size) unload();
    if (service) return service;
    if (!installed() || now() < restingUntil) return null;
    const child = fork(file);
    service = child;
    loadedFor = wanted.for;
    child.stderr?.on('data', (chunk) => log('voice:', String(chunk).trim().slice(0, 300)));
    child.on('message', (message) => {
      if (service !== child) return;
      if (message?.type === 'ready') {
        failures = 0;
        return log(`voice loaded: ${name}${message.accent ? ` (${message.accent})` : ''}, ${message.loadMs} ms${message.threads ? `, ${message.threads} threads` : ''}`);
      }
      if (message?.type === 'part') return settle(message.id, 'part', { bytes: message.bytes, type: message.mime, seconds: message.seconds });
      if (message?.type === 'sound') return settle(message.id, 'resolve', { bytes: message.bytes, type: message.mime, seconds: message.seconds, tookMs: message.tookMs });
      if (message?.type === 'error') {
        log('voice error:', message.detail);
        if (message.id !== undefined) return settle(message.id, 'reject', new Error(message.detail));
        // It never loaded: nothing it's asked will come.
        failed(child);
      }
    });
    child.on('exit', (code) => {
      if (service !== child) return;
      log('voice service exited', code);
      failed(child);
    });
    child.postMessage({ type: 'start', ...wanted.message });
    rest();
    return child;
  }

  function failed(child) {
    if (service !== child) return;
    failures += 1;
    if (failures >= FAILURES) {
      restingUntil = now() + REST_MS;
      failures = 0;
      log(`voice: ${name} isn’t starting; it’s left alone for ${Math.round(REST_MS / 60000)} minutes`);
    }
    unload('The voice stopped');
  }

  return {
    /** 'ready' (it speaks) | 'missing' (the model isn't downloaded) | 'resting' (it wouldn't start) */
    get state() {
      if (!installed()) return 'missing';
      return now() < restingUntil ? 'resting' : 'ready';
    },
    get loaded() {
      return !!service;
    },
    /** Loads it ahead of the first line: someone's started talking to him. `voice`: for that one of his voices. */
    warm(named) {
      if (load(named)) rest();
    },
    /**
     * A line's sound. `tight`: it runs on into the next with no pause written, so none is left at its end. `speed`:
     * how fast against his usual 1, kept between 0.88 and 1.15, where the voice can be. `voice`: which of his voices
     * (voices.js), when it isn't the one Settings names here. `stream`: it's wanted as it's made: `parts` (parts.js) in
     * place of its bytes, as soon as there's one, from a voice that's made in parts.
     * @returns {Promise<{bytes:Uint8Array|null, type:string, seconds:number, tookMs:number, parts?:object}|null>} null when it isn't there
     */
    sound(text, { signal, tight = false, speed = 1, stream = false, voice: named = voice() } = {}) {
      const child = load(named);
      if (!child || signal?.aborted) return Promise.resolve(null);
      lines += 1;
      const id = lines;
      return new Promise((resolve, reject) => {
        /** Its parts, once the first has come. */
        let parts = null;
        const drop = () => {
          if (service === child) child.postMessage({ type: 'drop', id });
          settle(id, 'resolve', null);
        };
        signal?.addEventListener('abort', drop, { once: true });
        const done = (finish) => (value) => {
          signal?.removeEventListener('abort', drop);
          if (parts) parts.end(value instanceof Error ? value : null);
          else finish(value);
        };
        const limit = setTimeout(() => {
          if (service === child) child.postMessage({ type: 'drop', id });
          settle(id, 'reject', new Error('The voice took too long'));
        }, lineMs);
        waiting.set(id, {
          resolve: done(resolve),
          reject: done(reject),
          limit,
          part({ type, ...part }) {
            if (parts) return parts.add(part);
            parts = createParts();
            parts.add(part);
            resolve({ parts, bytes: null, type, seconds: 0, tookMs: 0 });
          }
        });
        // Never far from his usual: a voice sped up or slowed much isn't his.
        const pace = Math.min(1.15, Math.max(0.88, Number(speed) || 1));
        child.postMessage({ type: 'say', id, text, ...say(named, { tight, speed: pace, stream }) });
        rest();
      });
    },
    /** Quitting, or the assistant switched off. */
    stop() {
      unload();
    }
  };
}
