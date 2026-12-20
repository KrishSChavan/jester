/**
 * Jester working any app on the user's iPhone (step 4, the user's choices 2026-12-20): the line between his brain's
 * phone task loop here on his server (agent/phone-loop.js) and Jester's iPhone app, which relays each command to the
 * helper on the phone (iCTRL's runner, on 127.0.0.1 there) and its result back. Pure: no network of its own and a clock
 * that's given, so a test can drive it; web-gateway.js's POST /phone-task hands each request here (main.js).
 *
 * A task is opened here when his brain starts one (phone-hands.js startTask), by an id nobody can guess (32 hex
 * characters), and the app is told it over his page's socket (jester/phone-task). From then on the app's own native
 * side polls, with his key, whether its page is open or not:
 *
 *   app → server  {phone, task, done?: Result}     held here up to 20 s; answered with one of
 *                 {ok:true, cmd: Command} | {ok:true, wait:true} | {ok:true, end:true, say?} | {ok:false, gone:true}
 *                 and polled again at once, with the command's Result as `done` once it's done
 *   app → server  {phone, task, said: 'stop'|'yes'|'no'|'answer', ask?, text?}   answered at once {ok:true}: what the
 *                 phone heard during the task. 'stop' ends it (the held poll is answered `end`). 'yes'/'no', or
 *                 'answer' with the user's own words (`text`), answer a question only as its number (`ask`): the
 *                 question the task is asking now, said on the phone (a `say` with that `ask`); any other is let go
 *
 * Commands go one at a time, each by its own id, and each has its wait (screen 20 s; act 20 s, 25 s more for each
 * action and any wait it holds; say 5 s), counted from when the app was given it. An act's 25 s an action is the
 * phone's worst case for a risky one (the review, 2026-12-20: the helper started 12 s, the lock checked 3 s, a spoken
 * warning up to 12 s, the 3 s countdown, an open up to 14 s): shorter, his loop gave up on a step the phone then did.
 * A command given in a poll whose answer never reached the app (its connection dropped) is given again in its next
 * poll: it polls only after it's done what it got, and answers an id it has done from what it kept, so nothing's tapped
 * twice. A result that comes again (a retry after a dropped line) is let go: its command is settled.
 * Nothing heard from the app for 30 s, and no command of its at work, ends the task ("Jester on your phone stopped
 * answering").
 *
 * The loop's side is a session (open): screen, act and say, each resolving with the app's Result or why there's none
 * (`over`, `timeout`); end; stop; and an AbortSignal for when it's over however it ended. Nothing it's given or told is
 * logged but ids and kinds: never a screen's words, or what was typed.
 */

import crypto from 'node:crypto';

/** How long each part waits (the contract's): a poll held, the app quiet, and each command by its kind. */
export const PHONE_TASK_WAITS = Object.freeze({ pollMs: 20_000, quietMs: 30_000, screenMs: 20_000, actMs: 20_000, perActionMs: 25_000, sayMs: 5_000 });
/** The most a request to /phone-task may hold: a screen's picture comes in it (web-gateway.js). */
export const PHONE_TASK_BYTES = 3 * 1024 * 1024;
/** A task's id: 16 random bytes, as lowercase hex (the phone takes either case, and is sent lowercase). */
export const TASK_ID = /^[0-9a-f]{32}$/;
/** What the phone hears during a task and sends: a stop, or the answer to a question it said ('answer': their own words). */
export const PHONE_SAID = Object.freeze(['stop', 'yes', 'no', 'answer']);
/** The most of an answer in the user's own words the phone sends, and that's taken. */
export const PHONE_ANSWER_CHARS = 200;
/** Why a task that heard nothing from the app ended, in plain words. */
export const QUIET_WORDS = 'Jester on your phone stopped answering';
/** A command that wasn't answered in its time. */
export const LATE_WORDS = 'Jester on your phone didn’t answer in time';
/** Tasks open at once: past this, the oldest is ended (one phone does one at a time; another may be starting). */
const MOST_TASKS = 4;
/** A task that's over is kept this long for the app's next poll to be told so (`end`), then forgotten (`gone`). */
const ENDED_KEEP_MS = 60_000;
/** The most of the `say` an end carries. */
const SAY_CHARS = 300;
/** An open question's choices said with it, at most. */
const MOST_OPTIONS = 4;

/** How long the app has for a command, from when it's given it. */
export function commandWaitMs(command, waits = PHONE_TASK_WAITS) {
  if (command?.op === 'say') return waits.sayMs;
  if (command?.op === 'act') {
    const actions = Array.isArray(command.actions) ? command.actions : [];
    const waited = actions.reduce((sum, action) => sum + (action?.do === 'wait' ? Math.min(10, Math.max(0, Number(action.s) || 0)) * 1000 : 0), 0);
    return waits.actMs + waits.perActionMs * actions.length + waited;
  }
  return waits.screenMs;
}

const short = (id) => String(id).slice(0, 6);

/**
 * @param {object} [deps]
 * @param {typeof PHONE_TASK_WAITS} [deps.waits]
 * @param {() => number} [deps.now]
 * @param {(fn:Function, ms:number) => any} [deps.setTimer]
 * @param {(timer:any) => void} [deps.clearTimer]
 * @param {() => string} [deps.makeId]  a task's id (TASK_ID)
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createPhoneTasks({ waits = PHONE_TASK_WAITS, now = Date.now, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (timer) => clearTimeout(timer), makeId = () => crypto.randomBytes(16).toString('hex'), log = () => undefined } = {}) {
  /** The tasks open, and those over whose end the app hasn't been told yet, by id. */
  const tasks = new Map();

  const unref = (timer) => {
    timer?.unref?.();
    return timer;
  };

  /** A held poll answered (and let go). An `end` told is the task's last word: it's forgotten then. */
  function answerHeld(task, answer) {
    const held = task.held;
    if (!held) return;
    task.held = null;
    clearTimer(held.timer);
    if (answer.end) forget(task);
    held.resolve(answer);
  }

  /** The app's next word from this task: its end, once, and then it's gone. */
  function endAnswer(task) {
    forget(task);
    return { ok: true, end: true, ...(task.over.say ? { say: task.over.say } : {}) };
  }

  function forget(task) {
    task.endTold = true;
    clearTimer(task.forgetTimer);
    if (tasks.get(task.id) === task) tasks.delete(task.id);
  }

  /** What a command waiting is answered with once the task is over. */
  const overResult = (task) => ({ ok: false, over: task.over?.why || 'ended', error: task.over?.why === 'quiet' ? `${QUIET_WORDS}.` : 'The task is over.' });

  /**
   * The task over: why ('ended' by the loop, 'stopped' by the user, 'quiet', 'replaced'), and what's said with its end.
   * Everything waiting on it is answered; the loop's signal ends; the app is told at its held poll, or its next.
   */
  function finish(task, why, say = '') {
    if (task.over) return false;
    task.over = { why, say: String(say ?? '').replace(/\s+/g, ' ').trim().slice(0, SAY_CHARS) };
    clearTimer(task.quietTimer);
    for (const entry of task.pending.values()) {
      clearTimer(entry.timer);
      entry.resolve(overResult(task));
    }
    task.pending.clear();
    task.queue = [];
    log(`phone task ${short(task.id)}: over (${why})`);
    task.controller.abort(Object.assign(new Error(why === 'quiet' ? QUIET_WORDS : 'The phone task is over'), { name: 'AbortError', code: why }));
    if (task.held) answerHeld(task, endAnswer(task));
    else task.forgetTimer = unref(setTimer(() => forget(task), ENDED_KEEP_MS));
    return true;
  }

  /** Nothing heard from the app for quietMs: over, unless a command it was given is still within its own wait. */
  function quiet(task) {
    clearTimer(task.quietTimer);
    task.quietTimer = unref(setTimer(() => {
      if (task.over) return;
      if ([...task.pending.values()].some((entry) => entry.delivered)) return quiet(task);
      finish(task, 'quiet');
    }, waits.quietMs));
  }

  /** A command's wait begins as the app is given it. */
  function given(task, entry) {
    entry.delivered = true;
    if (entry.timer) return;
    entry.timer = unref(setTimer(() => {
      if (!task.pending.has(entry.command.id)) return;
      task.pending.delete(entry.command.id);
      log(`phone task ${short(task.id)}: ${entry.command.op} #${entry.command.id} not answered in time`);
      entry.resolve({ ok: false, timeout: true, error: `${LATE_WORDS}.` });
    }, commandWaitMs(entry.command, waits)));
  }

  /** The next command, to the poll held now, if there's one of each. */
  function deliver(task) {
    if (!task.held || !task.queue.length) return;
    const entry = task.queue.shift();
    given(task, entry);
    answerHeld(task, { ok: true, cmd: entry.command });
  }

  function send(task, fields) {
    if (task.over) return Promise.resolve(overResult(task));
    const command = { id: task.next, ...fields };
    task.next += 1;
    return new Promise((resolve) => {
      const entry = { command, resolve, timer: null, delivered: false };
      task.pending.set(command.id, entry);
      task.queue.push(entry);
      deliver(task);
    });
  }

  /** A command's Result, from a poll: only one this task was given and is still waiting on. */
  function take(task, done) {
    const id = Number(done?.id);
    const entry = Number.isSafeInteger(id) ? task.pending.get(id) : null;
    if (!entry?.delivered) return;
    task.pending.delete(id);
    clearTimer(entry.timer);
    const { id: _id, ...result } = done;
    log(`phone task ${short(task.id)}: ${entry.command.op} #${id} ${result.ok === true ? 'done' : result.helper ? `helper ${String(result.helper).slice(0, 20)}` : result.cancelled ? 'cancelled' : 'not done'}`);
    entry.resolve({ ...result, ok: result.ok === true });
  }

  function poll(task, body, signal) {
    task.heardAt = now();
    quiet(task);
    if (body.done && typeof body.done === 'object' && !Array.isArray(body.done)) take(task, body.done);
    if (task.over) return endAnswer(task);
    // One poll held at a time: an older one still held (a retry after a dropped line) is let go.
    if (task.held) answerHeld(task, { ok: true, wait: true });
    // Given before, and neither answered nor timed out: the answer it came in never reached the app.
    const again = [...task.pending.values()].find((entry) => entry.delivered);
    if (again) return { ok: true, cmd: again.command };
    const entry = task.queue.shift();
    if (entry) {
      given(task, entry);
      return { ok: true, cmd: entry.command };
    }
    return new Promise((resolve) => {
      const held = { resolve, timer: null };
      held.timer = unref(setTimer(() => {
        if (task.held === held) answerHeld(task, { ok: true, wait: true });
      }, waits.pollMs));
      task.held = held;
      // The app went before it was answered: nothing's given into a line that's gone.
      signal?.addEventListener?.('abort', () => {
        if (task.held !== held) return;
        task.held = null;
        clearTimer(held.timer);
        resolve({ ok: true, wait: true });
      }, { once: true });
    });
  }

  function heard(task, body) {
    const word = String(body.said);
    if (!PHONE_SAID.includes(word)) return { ok: false, error: 'That isn’t a word the task listens for.' };
    if (word === 'stop') {
      log(`phone task ${short(task.id)}: heard stop`);
      finish(task, 'stopped');
      return { ok: true };
    }
    // An answer is taken only for the question open now, and only one the phone said itself (the review, 2026-12-20):
    // a yes heard while a question asked only in the chat waits, or a late one meant for the question before, is
    // nobody's. The phone's ear has no echo cancelling, and hears the TV and the app being worked as well as the user.
    const ask = Number(body.ask);
    const question = task.asking ? task.question : null;
    const fits = !!question && Number.isSafeInteger(ask) && ask === question.n && (question.open ? word === 'answer' : word !== 'answer');
    const text = word === 'answer' && typeof body.text === 'string' ? body.text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, PHONE_ANSWER_CHARS) : '';
    if (!fits || (word === 'answer' && !text)) {
      log(`phone task ${short(task.id)}: heard ${word}, not taken (not the question open)`);
      return { ok: true };
    }
    // Their own words are never logged: only that they came.
    log(`phone task ${short(task.id)}: heard ${word} for question ${ask}`);
    // One answer to a question: the same heard twice (a retry) answers nothing more.
    task.question = null;
    if (task.onHeard) {
      try {
        task.onHeard(word, text);
      } catch (err) {
        log(`phone task ${short(task.id)}: a word heard couldn’t be passed on:`, err.message);
      }
    }
    return { ok: true };
  }

  function sessionOf(task) {
    return {
      id: task.id,
      caption: task.caption,
      /** Ends as the task does, however it ends; its reason's `code` says how ('stopped', 'quiet', 'ended', 'replaced'). */
      signal: task.controller.signal,
      /** Why it's over, or '' while it isn't. */
      get over() {
        return task.over?.why || '';
      },
      /**
       * Whether the loop's waiting on a question now: only then is an answer heard on the phone passed on. Its question
       * over (false), however it was answered, the phone's answer to it is too late.
       */
      get asking() {
        return task.asking;
      },
      set asking(value) {
        task.asking = value === true;
        if (!task.asking) task.question = null;
      },
      /** Who's told an answer heard on the phone, `(word, text)`: 'yes' or 'no', or 'answer' with the user's own words. */
      onHeard(fn) {
        task.onHeard = typeof fn === 'function' ? fn : null;
      },
      screen: ({ picture = false } = {}) => send(task, { op: 'screen', picture: picture === true }),
      act: (actions, { approved = false } = {}) => send(task, { op: 'act', actions: Array.isArray(actions) ? actions : [], ...(approved === true ? { approved: true } : {}) }),
      /**
       * Said on the phone. `ask`: it's the question the task is asking (the contract's A, 2026-12-20), said with a number
       * of its own the phone sends back with the answer it hears; `open`: answered in the user's own words, with its
       * `options`. It's the only question the phone's answers are taken for, until the loop's done asking.
       */
      say: (text, { ask = false, open = false, options = [] } = {}) => {
        const fields = { op: 'say', text: String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 600) };
        if (ask === true && !task.over) {
          task.asks += 1;
          task.question = { n: task.asks, open: open === true };
          fields.ask = task.asks;
          if (open === true) {
            fields.open = true;
            const choices = (Array.isArray(options) ? options : []).filter((one) => typeof one === 'string').map((one) => one.replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean).slice(0, MOST_OPTIONS);
            if (choices.length) fields.options = choices;
          }
        }
        return send(task, fields);
      },
      /** Over, with what the app's told of how it went (its own line, for its Live Activity). */
      end: (say = '') => finish(task, 'ended', say),
      /** Called off here (the user said stop to his conversation, or pressed Stop on its card). */
      stop: () => finish(task, 'stopped')
    };
  }

  return {
    /**
     * A task opened for a phone (phone-hands.js startTask): its session, for the loop. `phone`: which phone it's for,
     * for the log.
     */
    open({ caption = '', phone = '' } = {}) {
      const open = [...tasks.values()].filter((task) => !task.over);
      for (const old of open.slice(0, Math.max(0, open.length - MOST_TASKS + 1))) finish(old, 'replaced');
      let id = String(makeId());
      while (!TASK_ID.test(id) || tasks.has(id)) id = crypto.randomBytes(16).toString('hex');
      const task = { id, phone: String(phone).slice(0, 64), caption: String(caption ?? '').slice(0, 80), controller: new AbortController(), queue: [], pending: new Map(), next: 1, held: null, over: null, endTold: false, quietTimer: null, forgetTimer: null, heardAt: now(), asking: false, onHeard: null, asks: 0, question: null };
      tasks.set(id, task);
      quiet(task);
      log(`phone task ${short(id)}: open`);
      return sessionOf(task);
    },

    /**
     * A request to /phone-task (web-gateway.js), signed in already: a poll or a word heard. `signal`: the request's own
     * line, ended if it goes before it's answered. A task that's over, or unknown (a "stop" from the lock screen after
     * the app was opened again), is `gone`: never an error the app would retry.
     * @returns {Promise<object>|object}
     */
    handle(body, { signal } = {}) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, status: 400, error: 'That wasn’t a phone task’s.' };
      const id = String(body.task ?? '').toLowerCase();
      const task = TASK_ID.test(id) ? tasks.get(id) : null;
      if (!task || task.endTold) return { ok: false, gone: true };
      if (body.said !== undefined) return task.over ? { ok: false, gone: true } : heard(task, body);
      return poll(task, body, signal);
    },

    /** The tasks open now, for the log or a checkup: ids and how many commands each is waiting on. */
    list: () => [...tasks.values()].filter((task) => !task.over).map((task) => ({ id: task.id, phone: task.phone, waiting: task.pending.size })),

    /** Every task ended (the server stopping). */
    close() {
      for (const task of [...tasks.values()]) finish(task, 'ended');
    }
  };
}
