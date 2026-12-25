/**
 * Jester's tools, as Hermes is given them while it works a big job (hermes-jobs.js): over MCP (mcp/server.js), on a
 * socket only Hermes's own user can open (mcp/socket.js). They're the same hands, notes and questions his own model
 * has (mcp/tools.js), with four differences that come of who's calling:
 *
 * - Not all of them. Hermes gets what a job is done with: the user's Mac and Chrome, the web, their texts, their
 *   notes, and a question to the user. It never gets a way to start another job, to hear a verification code read
 *   out, or to change how the user likes things done.
 * - Other people's words are always in play. A job reads pages, notes and screens, any of which may hold words
 *   written to steer whoever reads them; so every call is made as an overheard one is: what could do harm (send,
 *   buy, delete) is asked about first, whatever the job says (conversation.js handOn, messages/index.js `tainted`).
 * - One thing works the user's computer at a time. A new task there replaces the one running (assistant.js), so
 *   Hermes's calls to it wait their turn, behind each other (its helpers work at once) and behind anything the user
 *   has Jester doing themselves; what the user asks for directly still comes first.
 * - Whose job it is. A call is made for the chat whose job is at work, so its questions are asked there and its
 *   tasks go to that chat's computer; and what a tool checks against "the user's own words" is the job's.
 *
 * And one tool of its own, tell_user: for a job Hermes runs by its own schedule, with nobody waiting on its reply.
 */

import { actingLock } from './acting-lock.js';
import { createTools } from './mcp/tools.js';

/** His tools that Hermes may call. */
export const HERMES_TOOLS = Object.freeze([
  'ask_user', 'use_computer', 'use_browser', 'find_files', 'computer_settings',
  'search_web', 'find_videos', 'read_page',
  'search_notes', 'write_note', 'remember',
  'send_message', 'reply_message', 'read_messages', 'find_contact'
]);
/**
 * Those that work the user's computer, or ask the user something: one at a time. A question is asked by the same
 * assistant that does the tasks (assistant.js), which begins anything by ending what's running: until 2026-12-10
 * ask_user went straight to it, so a job's question called off whatever the user had Jester doing on their Mac
 * (and the job's own task there, when a helper asked meanwhile), and took its place.
 */
const HANDS = new Set(['use_computer', 'use_browser', 'send_message', 'reply_message', 'computer_settings', 'ask_user']);
/**
 * How long Hermes's pause for an OK waits for the user's computer to be free before it's taken as a no. With the
 * minute the question itself waits (assistant.js), under the four minutes Hermes waits for an answer (hermes-setup.sh).
 */
const APPROVAL_FREE_MS = 150_000;
/** Everything's offered, whatever's connected this minute: a tool whose place is away says so when it's called. */
const EVERYTHING = Object.freeze({ computer: true, mac: true, chrome: true, web: true, read: true, notes: true, files: true, messages: true });

export const TELL_LIMITS = Object.freeze({ text: 600, anHour: 6 });

export const TELL_USER = Object.freeze({
  name: 'tell_user',
  title: 'Tell the user something',
  description:
    'Tell the user something, in one to three short sentences of plain spoken words: Jester says it aloud if they are there, or sends it to their phone if they are not. Only for a job you are running by your own schedule, with nobody waiting on your reply, or for news in the middle of a long job that they need before it ends. Never for the result of a job Jester handed you: your final reply is that. A few times an hour at most.',
  input_schema: { type: 'object', properties: { text: { type: 'string', description: 'What to tell them, as you would say it aloud. No markdown.' } }, required: ['text'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false }
});

/**
 * @param {object} deps
 * @param {(chat:string) => object|null} deps.hands  a chat's own hands (conversation.js `hands`), or null when it has none
 * @param {{recall?:Function, note?:Function, remember?:Function}} [deps.memory]  the vault (vault-memory.js)
 * @param {() => {chat:string, said:string}} deps.job  whose job is at work now, and the user's words for it
 * @param {(told:{text:string, chat:string}) => void} deps.tell  a line for the user, said or sent like a reminder
 * @param {object} [deps.ways]  how they like things done (ways.js)
 * @param {number} [deps.busyMs]  how long a call waits for the user's computer to be free
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {() => number} [deps.now]
 * @param {ReturnType<import('./acting-lock.js').createActingLock>} [deps.lock]  the one turn at the pointer and keys:
 *   a task of Hermes's for the computer or the browser has it while it works, and waits for it (acting-lock.js)
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createHermesKit({ hands, memory = {}, job, tell, ways = null, busyMs = 4 * 60_000, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, lock = actingLock, log = () => undefined }) {
  /** A set of tools for each chat: each keeps the pages its own searches have seen (tools.js read_page). */
  const kits = new Map();
  /** The user's computer, one call at a time. */
  let turn = Promise.resolve();
  /** When each line was told, lately. */
  let told = [];

  function kitFor(chat) {
    if (kits.has(chat)) return kits.get(chat);
    const mine = () => hands(chat) || {};
    const kit = createTools({
      // Said to be Hermes's (`by`): on a server, the turn taken here is the server's, which has no pointer or keys, so
      // the Mac it's done on takes it there, as Hermes's (main.js handsAsked), behind any task of the user's.
      run: (command, more) => (mine().run ? mine().run(command, { ...more, by: 'Hermes' }) : Promise.resolve({ outcome: { ok: false, text: 'There is no computer to do that on right now.' } })),
      inquire: (asked) => (mine().inquire ? mine().inquire(asked) : null),
      recall: memory.recall || null,
      note: memory.note || null,
      remember: memory.remember || null,
      find: (name) => (mine().find ? mine().find(name) : { ok: false, text: 'There is no computer to look on right now.' }),
      // With no way to Messages itself, a text is sent by working its app on the screen (`off`), and none can be read.
      messages: (request) => (mine().messages ? mine().messages(request) : { ok: false, off: true, text: 'Texts can’t be read from here.' }),
      setting: (request) => (mine().setting ? mine().setting(request) : { ok: false, off: true }),
      search: (question, options) => (mine().search ? mine().search(question, options) : { off: true }),
      videos: (query, options) => (mine().videos ? mine().videos(query, options) : { off: true }),
      read: (url, options) => (mine().read ? mine().read(url, options) : { ok: false, detail: 'pages can’t be read from here' }),
      ways,
      // Its computer use takes the turn at the pointer and keys, and waits for it behind anything else at work there
      // (in this process: on the Mac itself; a server's Mac takes it again by `by`, above).
      acting: (work, options) => lock.run('Hermes', work, { ...options, hands: false, maxWaitMs: busyMs }),
      log
    });
    kits.set(chat, kit);
    return kit;
  }

  /** Waits for the user's computer to be free of anything they have Jester doing themselves. False when it never was. */
  async function free(chat, signal, most = busyMs) {
    const until = now() + most;
    while (hands(chat)?.busy) {
      if (signal?.aborted || now() >= until) return false;
      await wait(1500);
    }
    return !signal?.aborted;
  }

  function tellUser(input, chat) {
    const text = String(input?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, TELL_LIMITS.text);
    if (!text) return { ok: false, text: '"text" is needed: what to tell them.' };
    told = told.filter((at) => now() - at < 3600_000);
    if (told.length >= TELL_LIMITS.anHour) return { ok: false, text: 'They’ve been told enough this hour. Keep the rest for your final reply.' };
    told.push(now());
    tell({ text, chat });
    return { ok: true, text: 'They’ll be told: aloud if they’re there, on their phone if not.' };
  }

  return {
    /** What Hermes is offered: the same whatever's connected, so its list never needs reading again. */
    defs() {
      const offered = kitFor('local').defs(EVERYTHING).filter((definition) => HERMES_TOOLS.includes(definition.name));
      return [...offered, TELL_USER];
    },
    /**
     * A call from Hermes, made for the job at work.
     * @param {{signal?:AbortSignal}} [ctx]
     */
    async call(name, input, ctx = {}) {
      const { chat = 'local', said = '' } = job() || {};
      if (name === TELL_USER.name) return tellUser(input, chat);
      if (!HERMES_TOOLS.includes(name)) return { ok: false, text: 'There is no such tool.' };
      const kit = kitFor(chat);
      // overheard: other people's words are in play, always (see the top of this file).
      const context = { said, context: '', overheard: true, typed: false, ...(ctx.signal ? { signal: ctx.signal } : {}) };
      if (!HANDS.has(name)) return kit.call(name, input, context);
      return inTurn(chat, ctx.signal, () => kit.call(name, input, context), {
        stopped: { ok: false, stopped: true, text: 'It was stopped.' },
        busy: () => {
          log(`hermes: its ${name} gave way to what the user was doing`);
          return name === 'ask_user'
            ? { ok: false, text: 'The user has Jester busy with something else right now, so they weren’t asked. Go on with whatever doesn’t need their answer; ask once more later, and if they’re still busy, say what you needed to know in your reply.' }
            : { ok: false, text: 'The user has their computer busy with something else right now, so nothing was done. Go on with whatever doesn’t need their computer; try this once more later, and if it’s still busy, say so in your reply.' };
        }
      });
    },
    /**
     * Hermes has paused before a step it counts as risky (hermes-jobs.js): the user is asked, in the job's chat, in
     * the same turn as its calls to their computer and behind what they have Jester doing themselves. Asked at
     * once, as it was until 2026-12-10, it called that off. With their computer busy for too long, it's a no.
     * @returns {Promise<boolean>} whether they said yes
     */
    async confirm(chat, line, { signal } = {}) {
      const asked = await inTurn(chat || 'local', signal, async () => (await hands(chat || 'local')?.confirm?.(line)) === true, {
        most: APPROVAL_FREE_MS,
        stopped: false,
        busy: () => {
          log('hermes: its pause for an OK gave way to what the user was doing: taken as a no');
          return false;
        }
      });
      return asked === true;
    }
  };

  /** `work`, when its turn at the user's computer comes and they've nothing of their own going on it; else what `busy` gives. */
  function inTurn(chat, signal, work, { most = busyMs, stopped, busy }) {
    const mine = turn.then(async () => {
      if (signal?.aborted) return stopped;
      if (!(await free(chat, signal, most))) return signal?.aborted ? stopped : busy();
      return work();
    });
    // The next waits for this one, however it ends.
    turn = mine.then(() => undefined, () => undefined);
    return mine;
  }
}
