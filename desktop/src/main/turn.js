/**
 * Whether the user sounds finished, asked at each short pause (turn/service.js: Smart Turn, on this computer).
 *
 * Never something he depends on: with no model here, the setting off, the process gone or an answer that's late,
 * `ask` says null and a turn ends as it always did, on 0.6 s of quiet. An answer's only any use before that, so on a
 * computer too slow to give one in time, three times running, it's let go of till he's next started.
 */

import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const TURN_SERVICE = fileURLToPath(new URL('./turn/service.js', import.meta.url));

/** Said to be finished above this, as Pipecat's own code has it (local_smart_turn_v3.py). */
export const FINISHED = 0.5;
/** An answer slower than this comes after the turn would have ended by itself: 0.3 s into the pause it's asked, and 0.6 s ends it. */
export const LATE_MS = 250;
const LATE_MOST = 3;
/** One that never comes is no longer waited on. */
const GIVE_UP_MS = 1000;
/** A process that keeps going away is left alone. */
const DIED_MOST = 3;

/**
 * Four threads take a third of the time one does (51 ms against 167 on an M4 Pro, 2026-12-25), and half the cores are
 * the recognizer's and his voice's.
 */
export const turnThreads = (cores = os.availableParallelism?.() || os.cpus().length) => Math.max(1, Math.min(4, Math.floor(cores / 2)));

/**
 * @param {object} deps
 * @param {() => object} deps.fork  starts turn/service.js
 * @param {() => string} deps.model  where the model is, or '' when it isn't here
 * @param {() => boolean} [deps.on]  the setting
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createTurnSense({ fork, model, on = () => true, threads = turnThreads(), giveUpMs = GIVE_UP_MS, log = () => undefined }) {
  let child = null;
  let ready = false;
  /** Listening's going on, so it's wanted. */
  let wanted = false;
  let died = 0;
  let late = 0;
  let asked = 0;
  /** @type {Map<number, (answer:{score:number, ms:number}|null) => void>} */
  const waiting = new Map();

  const forget = () => {
    ready = false;
    for (const answer of [...waiting.values()]) answer(null);
  };

  function start() {
    const file = model();
    if (child || !wanted || !on() || !file || died >= DIED_MOST || late >= LATE_MOST) return;
    const mine = fork();
    child = mine;
    mine.stderr?.on('data', (chunk) => log('turn:', String(chunk).trim()));
    mine.on('message', (message) => {
      if (child !== mine) return;
      if (message?.type === 'ready') {
        ready = true;
        log(`turn model loaded: Smart Turn in ${message.loadMs} ms`);
      } else if (message?.type === 'said') {
        late = message.ms > LATE_MS ? late + 1 : 0;
        waiting.get(message.id)?.({ score: message.score, ms: message.ms });
        if (late < LATE_MOST) return;
        log(`turn model let go: it takes ${message.ms} ms here, too long to be any use`);
        stop();
      } else if (message?.type === 'error') {
        log('turn model error:', message.detail);
        if (Number.isFinite(message.id)) waiting.get(message.id)?.(null);
        // It never loaded: it won't the next time either.
        else {
          died = DIED_MOST;
          stop();
        }
      }
    });
    mine.on('exit', () => {
      if (child !== mine) return;
      child = null;
      died += 1;
      log('turn model process exited');
      forget();
      start();
    });
    mine.postMessage({ type: 'start', model: file, threads });
  }

  function stop() {
    const mine = child;
    child = null;
    forget();
    mine?.kill();
  }

  return {
    /** Listening's begun (true) or over (false): it's loaded only meanwhile. */
    want(listening) {
      wanted = listening === true;
      this.sync();
    },
    /** The setting changed, or the model's arrived. */
    sync() {
      if (wanted && on() && model()) start();
      else stop();
    },
    /** @returns {Promise<{score:number, ms:number}|null>} */
    ask(samples) {
      if (!ready) return Promise.resolve(null);
      const id = (asked += 1);
      return new Promise((resolve) => {
        const timer = setTimeout(() => answer(null), giveUpMs);
        const answer = (said) => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(said);
        };
        waiting.set(id, answer);
        child.postMessage({ type: 'hear', id, samples });
      });
    },
    get ready() {
      return ready;
    }
  };
}
