/**
 * His hands, when his brain is on a server (main.js's JESTER_SERVER): the user's computers'.
 *
 * A conversation (conversation.js) does things through two objects: `commands` (does the matcher know these
 * words, are they risky, are they the user's scripts, and do them) and `assistant` (is a task running, is a question
 * waiting, ask one, answer it, stop). On a server both are a computer's, over the web gateway's socket: each Mac runs
 * Jester too, with "Use Jester in the cloud" on (cloud-link.js), and does what's asked with its own voice runner and
 * assistant, exactly as it would for its own conversation.
 *
 * More than one computer can be connected (the user, 2026-11-18: "my laptop should be able to see if there are other
 * laptops with him signed in and coordinate with them"). Each chat has its own `commands` and `assistant` (`for`),
 * and what it asks goes to one computer (`pick`): the one named in the words ("on my desktop"), else the one the chat
 * is on, else the one touched last. A task's question comes back to the chat that started it.
 *
 * With no computer connected there are no hands: nothing is known or risky, a command is answered with why it can't
 * be done, and a question (a script's "Run it?") is asked here and answered by what the user says or types next.
 *
 * Controls, on his website, is a computer's scripts too: what its page asks goes to that computer (op 'scripts', the
 * page's message as it is), which decides what it may do (script-remote.js), and says when they've changed. And his
 * brain here knows them as the computer does (`scripts`, scripts.js createRemoteScripts): each computer sends what
 * its scripts are and what's on whenever that changes, and a run his brain chooses goes back to it (op
 * 'scripts-run'), which checks each step against its own jester.json again.
 *
 * Frames, on the gateway's socket:
 *   server → Mac   { t: 'hands', id, op, ...args }            op: knows | risky | scriptsAsk | run | show | confirm | answer | reask | cancel | scripts | scripts-run | find | messages | where | set
 *                                                             | media-now (what's playing: now-playing.js, or null)
 *                                                             | media-do { action: toggle|next|previous|volume, value?, app? } → { ok, media?, text? }
 *                                                             | restart → { ok, text?, updating? }: its app starts again, just after it answers (restart.js)
 *                                                             | checkup { ping } → its part of his checkup: doctor.js findings (doctor.js macPart)
 *                                                             | seal-for { phones: [{id, seal}] } → { boxes: [{phone, block, kind, version, box, sig}],
 *                                                             unpaired: [phoneId], changed: [phoneId], versions }: its scripts' shared files
 *                                                             sealed for each phone paired with it (phone-hands.js sealBoxes); a Mac from
 *                                                             before pairing answers the boxes alone, as an array
 *                                                             | pair { step: 'start', phone: {id, name}, seal, commit } → { sign, nonce, name }
 *                                                             | pair { step: 'reveal', phone: {id}, nonce } → { shown: true }: its dialog's
 *                                                             answer comes later, as 'phone-paired' (phone-pair.js); either may be
 *                                                             { refused: true, why }
 *   Mac → server   { t: 'hands-reply', id, result } | { t: 'hands-reply', id, error }
 *                                                             a run's result: { outcome, did? }, the outcome's own `did` (not done)
 *                                                             or one beside none (called off): what it got done, in plain words
 *   Mac → server   { t: 'hands-state', running, asking, answered?, abilities, engine, switches, doing }   whenever any of it changes
 *   Mac → server   { t: 'hands-ask', label, open?, options?, again?, kind? }   its task has a question: asked in the conversation.
 *                                                             open: answered in the user's own words (one of options, if any);
 *                                                             kind 'text': a text's (no Yes or No on the phone's lock screen)
 *   Mac → server   { t: 'hands-step', task, step }            a step of its task ("Click “Play”"), at most twice a second:
 *                                                             on the phone's card of the task (main.js macStep)
 *   Mac → server   { t: 'presence', idleSeconds }             how long since the user touched it
 *   Mac → server   { t: 'mic', dead, why?, text }             its always-on mic went dead, or came back (mic-watch.js): told
 *                                                             once each way, for his notification to the phone
 *   Mac → server   { t: 'update', text }                      what its Jester did about updating itself (self-update.js):
 *                                                             told here as any line of his is
 *   Mac → server   { t: 'restart', anyway? }                  "Restart Jester’s Server", from its menu bar: answered with
 *                                                             { t: 'restart-reply', ok, busy?, text } (restart.js)
 *   Mac → server   { t: 'told', text }                        typed in the Mac's own window: said to him here
 *   Mac → server   { t: 'note', text }                        a line the Mac said itself (a text came in): kept in the
 *                                                             conversation as his, who wrote and never what
 *   Mac → server   { t: 'pill-hidden' }                       its pill hidden with the ×: he stops listening on there
 *   Mac → server   { t: 'orb-tap' }                           its pill clicked: his orb tapped (main.js orbTapped)
 *   Mac → server   { t: 'scripts-changed', change, scripts? }  its scripts or what's on changed: Controls reads them again;
 *                                                             `scripts` is them as they are now (scripts.js snapshot)
 *   Mac → server   { t: 'scripts', scripts }                  them as they are, as it connects: for his brain only
 *   Mac → server   { t: 'phone-paired', phone, paired }       its pairing dialog answered (phone-pair.js): paired, its
 *                                                             boxes are asked for again
 *   Mac → server   { t: 'phone-boxes' }                       a shared file changed since it last sealed (phone-hands.js
 *                                                             createShareWatch): its boxes are asked for again
 *
 * Which Jester each computer is comes in its hello (web-gateway.js keeps it as `client.build`, build-stamp.js): listed
 * with it, for a checkup and the log, and the server's own goes back in the gateway's welcome.
 */

import { createRemoteScripts, snapshotIn } from './scripts.js';
import { nowPart, runRouted } from './phone-hands.js';
import { didLines } from '../../../jester-extension/src/common/done-so-far.js';
import { HOLD_MOST_MS } from './acting-lock.js';
import { ARM_MS, begunAt, tooSoon } from './answer-timing.js';
import { COMPOSE_IDLE_MS } from './compose.js';
import { TEXT_QUESTION_MOST } from './work-cards.js';

/** Quick questions about words: a Mac that doesn't answer in this long is taken as not knowing them. */
const QUICK_MS = 5000;
/** A task can take minutes; past this it's given up on here (the Mac may still finish it). */
const RUN_MS = 10 * 60 * 1000;
/** The longest a task there is waited for, however busy it says it is: as long as it can have the turn (acting-lock.js). */
const RUN_MOST_MS = HOLD_MOST_MS;
/** A question asked with no Mac, unanswered this long, is a no. */
const ASK_MS = 60 * 1000;

export const NO_MAC = 'Your Mac isn’t connected to me right now, so I can’t do that from here. Open me on it, with “Use Jester in the cloud” on, and ask again.';
/** Controls, with no Mac: its scripts are there. */
export const NO_MAC_SCRIPTS = 'They run on your Mac, and it isn’t connected to me right now. Open me on it, with “Use Jester in the cloud” on, and they’ll be here.';

/**
 * How long Controls waits on the Mac for each thing it asks: a folder picked, or a yes, waits on the user there; a
 * draft on the talking model; a run on the script (a light's first connection takes a few seconds).
 */
const SCRIPTS_MS = { choose: 10 * 60 * 1000, save: 10 * 60 * 1000, inspect: 3 * 60 * 1000, edit: 3 * 60 * 1000, run: 2 * 60 * 1000, 'scene-run': 2 * 60 * 1000, refresh: 2 * 60 * 1000, update: 3 * 60 * 1000 };
const SCRIPTS_QUICK_MS = 15000;
/** Steps his brain asked for, each as long as its script allows (up to five minutes), one after another. */
const SCRIPTS_RUN_MS = 10 * 60 * 1000;
/** A search of the computer's files by name: Spotlight's under a second, a walk of the home folder longer. */
const FIND_MS = 20000;
/** A setting on the computer: brightness takes a fifth of a second; the volume 2.5 s on the user's Mac; dark mode may wait ~20 s on macOS asking the user. */
const SETTING_MS = 40000;
/** Pictures or a video put up in a Mac's small viewer: its page and the player have to come. */
const VIEWER_MS = 9000;
/** Windows arranged: an app that isn't open may have to start, and one leave full screen. */
const WINDOWS_MS = 60000;
/** Texts on the Mac: a read is quick, but a send waits on the user's yes (and which Trisha), as long as a question does. */
const MESSAGES_MS = 3 * 60 * 1000;
/**
 * The phone's music card: what's playing is one osascript on the Mac. A Mac that doesn't say in this long (or one
 * from before, 2026-12-07, which says it doesn't know the op) has no card. A button pressed is that and a read.
 */
const MEDIA_MS = 9000;
const MEDIA_DO_MS = 6000;
/** A Mac's part of his checkup (doctor.js): its input helper and permissions are quick; a slow one is left out. */
const CHECKUP_MS = 20000;
/** Boxes for his phones: a few small files read and sealed on the Mac, for each phone. */
const SEAL_MS = 20000;
/** A pairing step on the Mac: a start or a reveal is answered at once (the dialog's answer comes on its own). */
const PAIR_MS = 15000;
/** A Mac's task's steps, taken at most this often: it sends them at most twice a second itself. */
const STEP_MS = 250;

const EMPTY = Object.freeze({ running: false, asking: false, abilities: {}, engine: '', switches: {}, doing: '' });

/** A computer's name as it's listened for in what's asked: "Krish’s MacBook Pro" → "krishs macbook pro". */
const plain = (text) => String(text ?? '').toLowerCase().replace(/[‘’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Whether words name a computer: all of its name ("on Krish's MacBook Pro"), or what kind it is where only one is
 * that ("on my MacBook", "on the iMac", "on my desktop" for the one that isn't a laptop).
 */
export function namedIn(text, computers) {
  const said = ` ${plain(text)} `;
  if (!/ (?:on|at|from|to|using) /.test(said)) return null;
  const whole = computers.filter((computer) => plain(computer.name) && said.includes(` ${plain(computer.name)} `));
  if (whole.length === 1) return whole[0];
  for (const word of ['macbook pro', 'macbook air', 'macbook', 'imac', 'mac mini', 'mac studio', 'laptop', 'desktop', 'pc']) {
    if (!new RegExp(` (?:on|at|from|to|using) (?:my |the )?${word} `).test(said)) continue;
    const laptop = (computer) => /macbook|laptop|book/.test(plain(computer.name));
    const fits = computers.filter((computer) => (word === 'laptop' ? laptop(computer) : word === 'desktop' || word === 'pc' ? !laptop(computer) : plain(computer.name).includes(word)));
    if (fits.length === 1) return fits[0];
  }
  return null;
}

/**
 * @param {object} deps
 * @param {(label:string, chat:string, more?:{open?:boolean, options?:string[], again?:boolean, compose?:string, kind?:'text'}) => void} [deps.onAsk]   a computer's task
 *   has a question for the user: ask it in the chat that started it. `compose`: the question is about an email being edited
 *   here (compose.js), asked on this server and never on a computer
 * @param {(gone:{name:string, since:number, abilities:object, scripts:object|null}) => void} [deps.onGone]   a computer went:
 *   what's known of it, kept so his connections are away rather than off, even after a restart (main.js)
 * @param {(chat:string, answered?:boolean|string) => void} [deps.onSettled]   that question's over (answered, left, or its computer gone): the phone's
 *   card for it goes (main.js showAsking)
 * @param {(text:string, computer:object) => void} [deps.onTold]   typed to him in a computer's own window
 * @param {(text:string, computer:object) => void} [deps.onUpdate]   what a computer's Jester did about updating itself
 * @param {(asked:{anyway:boolean}, computer:object) => {ok:boolean, busy?:boolean, text?:string}} [deps.onRestart]   this server asked to
 *   start again, from a computer's menu bar (restart.js)
 * @param {(text:string, computer:object) => void} [deps.onNote]   a line a computer said itself (a text came in), for the conversation to keep
 * @param {(state:object) => void} [deps.onChange]   a computer came, went, or its state changed
 * @param {(change:object) => void} [deps.onScriptsChanged]   a computer's scripts changed, or one came or went: Controls reads them again
 * @param {(chat:string, step:{task:string, step:string}, computer:object) => void} [deps.onStep]   a step of a computer's task, for the
 *   phone's card of the chat's task (main.js macStep)
 * @param {() => string} [deps.adopt]   the chat that takes a computer's task no chat here started (begun on the computer itself): the one in front
 * @param {ReturnType<import('./phone-hands.js').createPhoneHands>|null} [deps.phones]  his phones' own hands: a script's
 *   step may run on one of them instead (phone-hands.js)
 * @param {() => number} [deps.now]
 * @param {number} [deps.armMs]  how long a question asked here is up before a yes to it counts (answer-timing.js)
 */
export function createRemoteHands({ onMic = () => undefined, onUpdate = () => undefined, onRestart = () => ({ ok: false, text: 'He can’t restart from here.' }), onGone = () => undefined, onAsk = () => undefined, onSettled = () => undefined, onTold = () => undefined, onNote = () => undefined, onPillHidden = () => undefined, onOrbTap = () => undefined, onViewer = () => undefined, onSettings = () => undefined, onJoin = () => undefined, onLeave = () => undefined, onChange = () => undefined, onScriptsChanged = () => undefined, onStep = () => undefined, adopt = () => 'local', phones = null, log = () => undefined, now = Date.now, armMs = ARM_MS } = {}) {
  /** The computers connected, by the gateway's client: { client, id, name, state, idle, joinedAt, owner }. */
  /**
   * The last computer that went, while none is connected: its name, when it went, what it could do and its scripts.
   * His connections (connections.js) are then away, not off: still where a task belongs, and done when it's back.
   * @type {{name:string, since:number, abilities:object, scripts:object|null}|null}
   */
  let lastGone = null;
  const macs = new Map();
  let nextId = 0;
  const waiting = new Map();
  let joins = 0;

  const idleOf = (mac) => (mac.idle ? mac.idle.seconds + (now() - mac.idle.at) / 1000 : Infinity);
  /** The one being used: touched last, and of those that haven't said, the one that came last. */
  const nearest = () => [...macs.values()].sort((a, b) => idleOf(a) - idleOf(b) || b.joinedAt - a.joinedAt)[0] || null;
  const byId = (id) => (id ? [...macs.values()].find((mac) => mac.id === id) || null : null);

  /**
   * Which computer something's asked of: the one named in the words, else the one the chat is on, else the one
   * being used.
   */
  function pick({ text = '', device = '' } = {}) {
    if (!macs.size) return null;
    if (macs.size === 1) return macs.values().next().value;
    return namedIn(text, [...macs.values()]) || byId(device) || nearest();
  }

  /** `alive`: a task's, whose time starts over with each step it says it's on (stillAt): it runs as long as it's working. */
  function request(mac, op, args = {}, timeoutMs = QUICK_MS, { alive = false } = {}) {
    if (!mac || !macs.has(mac.client)) return Promise.reject(Object.assign(new Error(NO_MAC), { code: 'no_mac' }));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const late = () => {
        waiting.delete(id);
        reject(Object.assign(new Error('The Mac didn’t answer in time'), { code: 'timeout' }));
      };
      const entry = { resolve, reject, timer: setTimeout(late, timeoutMs), client: mac.client };
      if (alive) {
        const until = now() + RUN_MOST_MS;
        entry.still = () => {
          clearTimeout(entry.timer);
          entry.timer = setTimeout(late, Math.max(0, Math.min(timeoutMs, until - now())));
        };
      }
      waiting.set(id, entry);
      mac.client.send({ t: 'hands', id, op, ...args });
    });
  }

  /** A Mac's task said something of itself (a step, a question): it's still at work, and still waited for. */
  const stillAt = (mac) => {
    for (const entry of waiting.values()) if (entry.client === mac.client) entry.still?.();
  };

  /** Ask a computer, and take `fallback` if it can't say. */
  const quick = (mac, op, args, fallback) => request(mac, op, args).catch((err) => (err.code !== 'no_mac' && log(`hands: ${op} not answered:`, err.message), fallback));

  function settleAll(client, why) {
    for (const [id, entry] of waiting) {
      if (client && entry.client !== client) continue;
      clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error(why), { code: 'no_mac' }));
      waiting.delete(id);
    }
  }

  /** A computer as it's listed: for Settings' Devices, and for him to know of. */
  const listed = (mac) => ({ id: mac.id, name: mac.name, line: mac.joinedAt, running: !!mac.state.running, asking: !!mac.state.asking, doing: mac.state.doing || '', engine: mac.state.engine || '', switches: { ...mac.state.switches }, abilities: mac.state.abilities, idleSeconds: idleOf(mac), chat: mac.owner || '', build: mac.client?.build || null });

  /** Whose scripts a chat sees: the computer it's on, if it has any; else the one being used that has some. */
  const hasScripts = (mac) => !!(mac?.scripts?.blocks.length || mac?.scripts?.scenes.length);
  /** Whether a computer has a script that shares files with his phones: only it is asked to seal, or to pair. */
  const sharesWithPhones = (mac) => !!mac?.scripts?.blocks.some((block) => block.manifest?.phone?.share?.length);
  function scriptsMac(device = '') {
    const own = byId(device);
    if (hasScripts(own)) return own;
    return [...macs.values()].sort((a, b) => idleOf(a) - idleOf(b) || b.joinedAt - a.joinedAt).find(hasScripts) || null;
  }

  /**
   * The user's scripts as his brain here has them, for a chat on `device` (scripts.js createRemoteScripts). A step may
   * run on one of his phones instead of the Mac (phone-hands.js runRouted): the one talked through first, then the
   * Mac, then another phone. With no phone that's said what it can do, it's all the Mac's, exactly as before.
   */
  function scriptsFor(device = () => '') {
    // With no computer connected, the last one's list: what a script works is still theirs to ask for, and offered
    // for when it's back (connections.js), though it can't run now, unless a phone can run it.
    const snapshot = () => scriptsMac(device())?.scripts || (macs.size ? null : lastGone?.scripts || null);
    /** The Mac these steps would go to, as runRouted sees it: whether it has a block, and one 'scripts-run'. */
    const macFor = () => {
      const mac = scriptsMac(device());
      return {
        has: (id) => !!mac && macs.has(mac.client) && !!mac.scripts?.blocks.some((block) => block.id === id),
        async run(steps) {
          try {
            const result = await request(mac, 'scripts-run', { steps: JSON.parse(JSON.stringify(steps)) }, SCRIPTS_RUN_MS);
            return result && typeof result === 'object' ? { ok: result.ok !== false, text: String(result.text || '').slice(0, 2000) } : { ok: false, text: 'Your Mac didn’t say how it went.' };
          } catch (err) {
            // A Mac that went before it answered may have run some of them already: they aren't run again elsewhere
            // (phone-hands.js runRouted), as a projector's power pressed twice is off again.
            return { ok: false, text: err.code === 'no_mac' ? NO_MAC_SCRIPTS : `Your Mac didn’t answer: ${err.message}.` };
          }
        }
      };
    };
    return createRemoteScripts({
      snapshot,
      now,
      async run(steps) {
        const mac = macFor();
        if (!phones?.count) return mac.run(steps);
        return runRouted({ steps, snapshot: snapshot(), mac, phones, device: device(), none: NO_MAC_SCRIPTS, log, now });
      },
      nowPart: (steps) => nowPart({ steps, snapshot: snapshot(), mac: macFor(), phones, device: device() })
    });
  }

  /**
   * A chat's own `commands` and `assistant` (conversation.js).
   * @param {string} chat  which chat they're for: a computer's question comes back to it
   * @param {() => string} [device]  the device that chat is on, when it's a computer: what's asked goes there first
   */
  function hands(chat = 'local', device = () => '') {
    /** The computer this chat last asked something of: its task, and its question, are this chat's. */
    let mine = null;
    /** A question asked here, with no computer: what settles it. */
    let localAsk = null;
    /** A task on the iPhone this chat has going (main.js phoneWork): how it's stopped. */
    let phoneWork = null;
    const target = (text) => pick({ text, device: device() });
    const own = (mac) => {
      mine = mac;
      if (mac) mac.owner = chat;
      return mac;
    };
    /** The computer whose task is this chat's: the one it last asked, or one with a task no chat started, if this chat's in front. */
    const current = () => {
      if (mine && macs.has(mine.client) && mine.owner === chat) return mine;
      return [...macs.values()].find((mac) => mac.owner === chat || (!mac.owner && adopt() === chat)) || null;
    };

    /**
     * `more`: a question answered in the user's own words, with its options: resolves to their answer, or null.
     * `compose`: an email being edited (compose.js), whose draft this question is about, and `idleMs` how long it waits
     * with nobody editing it (touch): asked here, on this server, never on a Mac, whose own minute and 300 characters
     * a box that's being typed into can't be held to. `quiet`: shown, not said here (a task on the iPhone says it there).
     * `signal`: the task it's for (a task on the iPhone's, main.js phoneWork); ended, the question goes with it, left
     * unanswered, so what's typed or said next isn't taken for its answer (the review, 2026-12-20).
     */
    function askHere(label, more = null, { compose = '', idleMs = 0, quiet = false, signal = null } = {}) {
      const open = !!more;
      if (signal?.aborted) return Promise.resolve(open ? null : false);
      localAsk?.settle(localAsk.open ? null : false);
      const options = Array.isArray(more?.options) ? more.options.slice(0, 4).map(String) : [];
      const idle = idleMs > 0 ? idleMs : ASK_MS;
      return new Promise((resolve) => {
        let timer = setTimeout(() => settle(open ? null : false), idle);
        const over = () => settle(open ? null : false);
        const settle = (answer) => {
          clearTimeout(timer);
          signal?.removeEventListener?.('abort', over);
          if (localAsk?.settle === settle) {
            localAsk = null;
            onSettled(chat);
          }
          resolve(open ? (typeof answer === 'string' && answer.trim() ? answer.trim() : null) : answer === true);
        };
        localAsk = { label, settle, open, options, askedAt: now(), ...(compose ? { compose } : {}),
          rearm: () => {
            clearTimeout(timer);
            timer = setTimeout(() => settle(open ? null : false), idle);
          } };
        onAsk(label, chat, { ...(open ? { open: true, options } : {}), ...(compose ? { compose } : {}), ...(quiet ? { quiet: true } : {}) });
        signal?.addEventListener?.('abort', over, { once: true });
      });
    }

    return {
      /** conversation.js's `scripts`: the user's own, on the computer this chat is on or the one being used. */
      scripts: scriptsFor(device),
      /** conversation.js's `commands`. */
      commands: {
        knows: (text) => quick(target(text), 'knows', { text }, false),
        risky: (text) => quick(target(text), 'risky', { text }, false),
        scriptsAsk: (text) => quick(target(text), 'scriptsAsk', { text }, false),
        /**
         * Files and folders by name, on the computer (find-files.js): only names and places come back. Asked like
         * knows or risky, never taken as this chat's: a task another chat has going there stays that chat's.
         */
        async find(name) {
          try {
            const found = await request(target(String(name ?? '')), 'find', { name: String(name ?? '').slice(0, 200) }, FIND_MS);
            return found && typeof found === 'object' ? { ok: found.ok !== false, text: String(found.text || '').slice(0, 4000) } : { ok: false, text: 'Your Mac didn’t say what it found.' };
          } catch (err) {
            return { ok: false, text: err.code === 'no_mac' ? NO_MAC : `Your Mac couldn’t look: ${err.message}.` };
          }
        },
        /**
         * The computer's own settings (system-settings.js): brightness, volume, dark mode, the lock. Asked like find,
         * never taken as this chat's. `off`: a Mac from before it had them (2026-12-05), which does them by hand.
         */
        async setting(asked) {
          const wanted = asked && typeof asked === 'object' ? { setting: String(asked.setting ?? '').slice(0, 40), ...(asked.to !== undefined ? { to: typeof asked.to === 'number' ? asked.to : String(asked.to).slice(0, 40) } : {}), ...(asked.by !== undefined ? { by: Number(asked.by) } : {}), ...(asked.screen === 'monitor' ? { screen: 'monitor' } : {}) } : {};
          try {
            const done = await request(target(wanted.setting || ''), 'setting', { request: wanted }, SETTING_MS);
            return done && typeof done === 'object' ? { ok: done.ok !== false, text: String(done.text || '').slice(0, 500) } : { ok: false, text: 'Your Mac didn’t say whether it changed.' };
          } catch (err) {
            if (/Not something the Mac does/.test(String(err.message))) return { ok: false, off: true, text: 'My app on this Mac is older: it changes settings by working System Settings by hand.' };
            return { ok: false, text: err.code === 'no_mac' ? NO_MAC : `Your Mac couldn’t change it: ${err.message}.` };
          }
        },
        /**
         * Windows put side by side or in the corners (voice-runner.js arrange), asked like a setting. `open`: what's open,
         * by title. `off`: a Mac from before it could (2026-12-24), which does it by hand.
         */
        async windows(asked) {
          const list = Array.isArray(asked?.windows) ? asked.windows.slice(0, 8) : [];
          try {
            const done = await request(target(list.map((one) => String(one?.app ?? '')).join(' ').slice(0, 200)), 'windows', { request: { windows: list } }, WINDOWS_MS);
            return done && typeof done === 'object' ? { ok: done.ok !== false, text: String(done.text || '').slice(0, 4000), ...(done.open ? { open: true } : {}) } : { ok: false, text: 'Your Mac didn’t say whether they moved.' };
          } catch (err) {
            if (/Not something the Mac does/.test(String(err.message))) return { ok: false, off: true, text: 'My app on this Mac is older: it moves windows by hand.' };
            return { ok: false, text: err.code === 'no_mac' ? NO_MAC : `Your Mac couldn’t move them: ${err.message}.` };
          }
        },
        /**
         * Texts on the computer (messages/index.js handle): what comes back is words for his model, other people's
         * marked as such, and never a code's figures. Its questions are asked through that computer's assistant.
         */
        async messages(asked) {
          try {
            const done = await request(target(String(asked?.to || asked?.who || '')), 'messages', { request: asked && typeof asked === 'object' ? asked : {} }, MESSAGES_MS);
            return done && typeof done === 'object' ? { ok: done.ok !== false, text: String(done.text || '').slice(0, 8000), ...(done.untrusted ? { untrusted: true } : {}), ...(done.off ? { off: true } : {}) } : { ok: false, text: 'Your Mac didn’t answer.' };
          } catch (err) {
            // A Mac from before Messages was its own (2026-12-04) has no such op: a text is sent the old way, by hand.
            if (/Not something the Mac does/.test(String(err.message))) return { ok: false, off: true, text: 'My app on this Mac is older: it texts by working Messages by hand.' };
            return { ok: false, text: err.code === 'no_mac' ? NO_MAC : `Your Mac couldn’t get to Messages: ${err.message}.` };
          }
        },
        /**
         * "How do I…?", pointed out on the Mac's screen and never done (show_me, agent/loop.js runGuide): op 'show',
         * taken as this chat's as a run is, since it has the Mac's turn at its screen while it's shown. A Mac from
         * before it could (2026-12-17) says it doesn't know the op: `off`, and he tells them in words instead.
         */
        async show(text, more = {}) {
          try {
            const came = await request(own(target(`${text} ${more?.said || ''}`)), 'show', { text: String(text ?? '').slice(0, 600) }, RUN_MS);
            if (!came || typeof came !== 'object') return { ok: false, text: 'Your Mac didn’t say what it showed.' };
            const shown = (Array.isArray(came.shown) ? came.shown : []).slice(0, 8).map((one) => ({ name: String(one?.name ?? '').slice(0, 60), say: String(one?.say ?? '').slice(0, 200) })).filter((one) => one.say);
            return { ok: came.ok === true, text: String(came.text || '').slice(0, 600), ...(shown.length ? { shown } : {}), ...(came.stopped ? { stopped: true } : {}) };
          } catch (err) {
            if (/Not something the Mac does/.test(String(err.message))) return { ok: false, off: true, text: 'My app on your Mac is older, and can’t point things out on its screen yet.' };
            return { ok: false, text: err.code === 'no_mac' ? NO_MAC : `Your Mac couldn’t show it: ${err.message}.` };
          }
        },
        /** `more`: where the conversation chose to have it done, and how the user likes things done (voice-runner.js run). */
        async run(text, said, context, more = {}) {
          try {
            // `by`: Hermes's, for the Mac to take the turn at its pointer and keys as Hermes's (main.js handsAsked).
            const result = await request(own(target(`${text} ${said || ''}`)), 'run', { text, said, context: context || {}, ...(more?.where ? { where: more.where } : {}), ...(Array.isArray(more?.ways) && more.ways.length ? { ways: more.ways } : {}), ...(more?.by === 'Hermes' ? { by: 'Hermes' } : {}) }, RUN_MS, { alive: true });
            // The outcome as the Mac sent it: one that stopped part way has `did`, what it got done (done-so-far.js),
            // which mcp/tools.js takes as it may. One called off has no outcome, and may have `did` beside it.
            const did = didLines(result?.did);
            return { outcome: result?.outcome ?? null, ...(did.length && !result?.outcome ? { did } : {}) };
          } catch (err) {
            return { outcome: { ok: false, text: err.code === 'no_mac' ? NO_MAC : `I couldn’t get your Mac to do that: ${err.message}.` } };
          }
        }
      },

      /** conversation.js's `assistant`: the computer's this chat is using, or a question asked here when there's none. */
      assistant: {
        get running() {
          return !!current()?.state.running || !!phoneWork;
        },
        get asking() {
          return !!localAsk || !!current()?.state.asking;
        },
        /** The question waiting, as far as it's known here: `open`, it wants their own words, not a yes or a no. */
        get asked() {
          if (localAsk) return { label: localAsk.label, options: [...localAsk.options], open: localAsk.open, ...(localAsk.compose ? { compose: localAsk.compose } : {}) };
          const mac = current();
          return mac?.state.asking ? { label: mac.asked?.label || '', options: [...(mac.asked?.options || [])], open: !!mac.asked?.open } : null;
        },
        /**
         * `more.compose`: an email waiting on this question (compose.js): asked here, with its own long wait. `more.here`:
         * a task's that's worked from here (a task on the iPhone: main.js phoneWork), asked in this chat and never on a
         * Mac, `quiet` when the phone says it itself, and gone with its task (`signal`).
         */
        confirm(label, more = {}) {
          if (typeof more?.compose === 'string' && more.compose) return askHere(String(label), null, { compose: more.compose.slice(0, 120), idleMs: Number(more.idleMs) > 0 ? Number(more.idleMs) : COMPOSE_IDLE_MS });
          if (more?.here === true) return askHere(String(label), null, { quiet: more.quiet === true, signal: more.signal || null });
          const mac = own(target(''));
          if (!mac) return askHere(String(label));
          return request(mac, 'confirm', { label: String(label) }, ASK_MS + QUICK_MS).then((yes) => !!yes, () => false);
        },
        /** A question only the user can settle (assistant.js inquire): asked on the computer in use, or here with none (or `here`). */
        inquire({ question, options = [], here = false, quiet = false, signal = null } = {}) {
          if (here === true) return askHere(String(question ?? ''), { options }, { quiet: quiet === true, signal });
          const mac = own(target(''));
          if (!mac) return askHere(String(question ?? ''), { options });
          return request(mac, 'inquire', { question: String(question ?? ''), options }, ASK_MS + QUICK_MS).then((answer) => (typeof answer === 'string' && answer.trim() ? answer.trim() : null), () => null);
        },
        /**
         * `when`: when the answer began (conversation.js answerAsked). Asked here, a yes begun in the question's first
         * half second isn't taken (answer-timing.js). Asked on a Mac, the answer goes with the question's id (so a
         * late one is never taken for the next) and how long ago it began: the Mac's clock isn't this one's.
         */
        answer(value, when = {}) {
          if (localAsk) {
            const answer = localAsk.open ? (typeof value === 'string' ? value : null) : value === true;
            const giving = localAsk.open ? typeof answer === 'string' && !!answer.trim() : answer === true;
            if (giving && tooSoon(localAsk.askedAt, begunAt(when, now), armMs)) {
              log('hands: an answer begun too soon after the question, not taken');
              return undefined;
            }
            return localAsk.settle(answer);
          }
          const mac = current();
          const began = begunAt(when, now);
          const told = { ...(typeof value === 'string' ? { yes: true, text: value } : value === null ? { yes: false, left: true } : { yes: !!value }),
            ...(mac?.asked?.qid ? { qid: mac.asked.qid } : {}), agoMs: Math.max(0, Math.round(now() - began)) };
          if (mac) request(mac, 'answer', told).catch(() => undefined);
          return undefined;
        },
        /** An email waiting on this question was changed on a page: its wait starts over. @returns {boolean} whether there was one */
        touch(id) {
          if (!localAsk?.compose || localAsk.compose !== String(id)) return false;
          localAsk.rearm();
          return true;
        },
        reask() {
          if (localAsk) {
            onAsk(localAsk.label, chat, { ...(localAsk.open ? { open: true, options: localAsk.options } : {}), ...(localAsk.compose ? { compose: localAsk.compose } : {}), again: true });
            return true;
          }
          const mac = current();
          if (!mac) return false;
          request(mac, 'reask').catch(() => undefined);
          return !!mac.state.asking;
        },
        /**
         * A task on the iPhone begun for this chat (main.js phoneWork): it's running until the returned release is
         * called, and a stop (cancel) stops it. One at a time: a new one takes the place of the one before.
         * @param {() => void} stop
         * @returns {() => void}
         */
        phoneTask(stop) {
          const mine = { stop };
          phoneWork = mine;
          return () => {
            if (phoneWork === mine) phoneWork = null;
          };
        },
        cancel() {
          localAsk?.settle(localAsk.open ? null : false);
          if (phoneWork) {
            const going = phoneWork;
            phoneWork = null;
            try {
              going.stop();
            } catch (err) {
              log('hands: a phone task couldn’t be stopped:', err.message);
            }
          }
          if (current()) return request(current(), 'cancel').catch(() => undefined);
          return Promise.resolve();
        }
      }
    };
  }

  const local = hands('local');

  return {
    /** The gateway's client said it's a computer of the user's. The same one again takes over from its older line. */
    join(client) {
      const id = String(client.device?.id || `mac-${client.id ?? ++joins}`);
      for (const [other, mac] of macs) {
        if (mac.id !== id || other === client) continue;
        settleAll(other, 'It connected again');
        macs.delete(other);
      }
      macs.set(client, { client, id, name: String(client.device?.name || 'your Mac'), state: { ...EMPTY }, idle: null, joinedAt: ++joins, owner: '' });
      log('hands: connected,', macs.size === 1 ? 'the Mac' : `${macs.size} computers`);
      // His settings and models, as the server has them, go to it (settings-sync.js).
      onJoin(client);
      onChange();
      onScriptsChanged({ mac: true });
    },
    /** A client went: if it was a computer, its hands go with it. */
    leave(client) {
      const gone = macs.get(client);
      if (!macs.delete(client)) return;
      lastGone = { name: gone.name, since: now(), abilities: { ...(gone.state.abilities || {}) }, scripts: gone.scripts || null };
      onGone(lastGone);
      if (gone?.state.asking) onSettled(gone.owner || adopt());
      onLeave(client);
      settleAll(client, NO_MAC);
      log('hands: a computer is gone;', macs.size, 'left');
      onChange();
      onScriptsChanged({ mac: macs.size > 0 });
    },
    /**
     * Pictures and videos in a Mac's small viewer (viewer.js), on the Mac he's talked to through: put up, or what's
     * asked of the one that's up. `window`: his window's in front there, so its page is the one to ask. null: a Mac
     * from before it had one (2026-12-25), or one that's gone.
     */
    async viewer(client, asked) {
      try {
        const done = await request(macs.get(client), 'viewer', { request: asked }, VIEWER_MS);
        return done && typeof done === 'object' ? { ok: done.ok === true, ...(done.window === true ? { window: true } : {}), ...(done.grid === true ? { grid: true } : {}), ...(typeof done.text === 'string' && done.text ? { text: done.text.slice(0, 200) } : {}) } : { ok: false };
      } catch (err) {
        return /Not something the Mac does/.test(String(err.message)) || err.code === 'no_mac' ? null : { ok: false };
      }
    },
    /** A frame from a client the gateway didn't take itself. */
    frame(client, frame) {
      const mac = macs.get(client);
      if (!mac) return;
      if (frame.t === 'hands-reply') {
        const entry = waiting.get(frame.id);
        if (!entry || entry.client !== client) return;
        waiting.delete(frame.id);
        clearTimeout(entry.timer);
        if (frame.error) entry.reject(new Error(String(frame.error)));
        else entry.resolve(frame.result);
      } else if (frame.t === 'hands-state') {
        const switches = frame.switches && typeof frame.switches === 'object' ? Object.fromEntries(Object.entries(frame.switches).filter(([, on]) => typeof on === 'boolean').slice(0, 8)) : {};
        const wasAsking = !!mac.state.asking;
        mac.state = { running: !!frame.running, asking: !!frame.asking, abilities: frame.abilities && typeof frame.abilities === 'object' ? frame.abilities : {}, engine: String(frame.engine || '').slice(0, 24), switches, doing: String(frame.doing || '').slice(0, 200) };
        // Its question's over: answered there (`answered`: what), or here, or left.
        const answered = typeof frame.answered === 'boolean' ? frame.answered : typeof frame.answered === 'string' && frame.answered.trim() ? frame.answered.slice(0, 200) : undefined;
        if (wasAsking && !mac.state.asking) onSettled(mac.owner || adopt(), answered);
        onChange();
      } else if (frame.t === 'hands-ask') {
        if (!mac.owner) mac.owner = adopt();
        // A text's question is its whole text (up to 600) and who it's for: cut at 300, a yes on the phone sent words
        // nobody saw there (work-cards.js TEXT_QUESTION_MOST).
        const label = String(frame.label || '').slice(0, frame.kind === 'text' ? TEXT_QUESTION_MOST : 300);
        const options = Array.isArray(frame.options) ? frame.options.slice(0, 4).map((option) => String(option).slice(0, 80)) : [];
        const open = frame.open === true || options.length > 0;
        // What kind of answer it wants, for the conversation that hears one before the Mac's state says; and its id,
        // for the answer to name (a Mac from before 2026-12-17 sends none). `kind` 'text': a text's, whose words the
        // phone's lock screen hides (live-activities.js; a Mac from before 2026-12-19 says none).
        const kind = frame.kind === 'text' ? { kind: 'text' } : {};
        mac.asked = { label, open, options, qid: typeof frame.qid === 'string' ? frame.qid.slice(0, 40) : '', ...kind };
        onAsk(label, mac.owner, { ...(open ? { open: true, options } : {}), ...(frame.again === true ? { again: true } : {}), ...kind });
      } else if (frame.t === 'told' && typeof frame.text === 'string' && frame.text.trim()) {
        mac.idle = { seconds: 0, at: now() };
        onTold(frame.text.trim().slice(0, 12000), listed(mac));
      } else if (frame.t === 'note' && typeof frame.text === 'string' && frame.text.trim()) {
        onNote(frame.text.trim().slice(0, 400), listed(mac));
      } else if (frame.t === 'pill-hidden') {
        onPillHidden(listed(mac));
      } else if (frame.t === 'viewer') {
        if (['opened', 'closed'].includes(frame.op)) onViewer({ op: frame.op, id: String(frame.id || '').slice(0, 40), card: frame.card }, client);
      } else if (frame.t === 'orb-tap') {
        onOrbTap(listed(mac));
      } else if (frame.t === 'restart') {
        mac.client.send({ t: 'restart-reply', ...onRestart({ anyway: frame.anyway === true }, listed(mac)) });
      } else if (frame.t === 'settings') {
        // A setting changed on the Mac (its menu bar, a voice command there): his, everywhere (settings-sync.js).
        onSettings(frame.values, client);
      } else if (frame.t === 'hands-step') {
        stillAt(mac);
        // A step of its task, for the phone's card of it: plain words, one line, and not a flood.
        const at = now();
        const step = String(frame.step ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
        if (!step || at - (mac.stepAt || 0) < STEP_MS) return;
        mac.stepAt = at;
        onStep(mac.owner || adopt(), { task: String(frame.task ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), step }, listed(mac));
      } else if (frame.t === 'mic' && typeof frame.text === 'string' && frame.text.trim()) {
        // Its mic went dead or came back: plain words, one line, for his notification to the phone.
        onMic({ dead: frame.dead === true, why: String(frame.why ?? '').slice(0, 20), text: frame.text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400) }, listed(mac));
      } else if (frame.t === 'update' && typeof frame.text === 'string' && frame.text.trim()) {
        // What its Jester did about updating itself, or why it couldn't: plain words, for him to tell them.
        onUpdate(frame.text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600), listed(mac));
      } else if (frame.t === 'presence' && Number.isFinite(frame.idleSeconds)) {
        mac.idle = { seconds: Math.max(0, frame.idleSeconds), at: now() };
      } else if (frame.t === 'scripts') {
        mac.scripts = snapshotIn(frame.scripts, now());
        log('hands: its scripts, for his brain here:', mac.scripts?.blocks.map((block) => block.id).join(', ') || 'none');
        // Its scripts come just after its hello, so as it joined it had none to seal for his phones (sealFor asks only a
        // Mac with scripts): now it has, the boxes are asked of it (phone-hands.js), when any of them shares files.
        if (sharesWithPhones(mac)) void phones?.boxesSoon?.();
        // Its scenes, for the phones to keep, so one can run a scene itself with the server down (phone-hands.js).
        phones?.scriptsChanged?.();
      } else if (frame.t === 'phone-paired' && typeof frame.phone === 'string') {
        // Its pairing dialog answered: the phone told, and its boxes asked for now (phone-hands.js paired).
        phones?.paired?.(frame.phone.slice(0, 64), frame.paired === true, { id: mac.id, name: mac.name });
      } else if (frame.t === 'phone-boxes') {
        // A file it shares with the phones changed on its own (createShareWatch): sealed again now.
        if (sharesWithPhones(mac)) void phones?.boxesSoon?.();
      } else if (frame.t === 'scripts-changed') {
        const change = frame.change && typeof frame.change === 'object' && !Array.isArray(frame.change) ? frame.change : {};
        // What they are now, checked as any jester.json is, for his brain here. A Mac that sent none keeps what it had.
        if (Object.hasOwn(frame, 'scripts')) mac.scripts = snapshotIn(frame.scripts, now());
        onScriptsChanged({ script: typeof change.script === 'string' ? change.script.slice(0, 64) : undefined });
        phones?.scriptsChanged?.();
      }
    },
    get connected() {
      return macs.size > 0;
    },
    /** The computers' clients, to send each what's theirs (settings-sync.js). */
    clients: () => [...macs.keys()],
    /** The computers connected, the one being used first. */
    list: () => [...macs.values()].sort((a, b) => idleOf(a) - idleOf(b) || b.joinedAt - a.joinedAt).map(listed),
    /**
     * A computer's own app, asked to start again (restart.js): it answers, then goes. One from before 2026-12-24 can't
     * be asked, and says so.
     */
    async restart(id) {
      try {
        const done = await request(byId(id), 'restart');
        return { ok: done?.ok === true, text: String(done?.text || '').slice(0, 300), ...(done?.updating === true ? { updating: true } : {}) };
      } catch (err) {
        return { ok: false, text: /Not something the Mac does/.test(String(err.message)) ? 'it’s an older version, which can’t be asked to' : err.code === 'no_mac' ? 'it isn’t connected' : String(err.message) };
      }
    },
    /** What the computer being used says it can do (abilities.js's state), or null with none connected. */
    get abilities() {
      return nearest()?.state.abilities || null;
    },
    /** The scripts his brain here knows now: the computer being used's, or with none connected the last one's. */
    scriptBlocks: () => scriptsMac()?.scripts?.blocks || (macs.size ? [] : lastGone?.scripts?.blocks || []),
    /**
     * The scenes his brain here knows now, as scriptBlocks' blocks (for the phone to keep, phone-hands.js): null while
     * none are known (a Mac connected that hasn't sent its scripts yet), so a phone isn't told there are none. Once one
     * has, and has none (the last scene and script removed on it), that's [], so the phones drop theirs: null there
     * left a phone running a scene the user had deleted, with the server down.
     */
    scriptScenes: () => {
      const mac = scriptsMac();
      if (mac) return mac.scripts.scenes;
      if (macs.size) return [...macs.values()].some((one) => one.scripts) ? [] : null;
      return lastGone?.scripts?.scenes || null;
    },
    /** With none connected, the last computer that was ({name, since, abilities, scripts}), or null. */
    get away() {
      return macs.size ? null : lastGone;
    },
    /**
     * The last computer that went, as kept before a restart. Its scripts are read back as a Mac's own are (snapshotIn):
     * kept as JSON (main.js macLastGone, storage.js), each block's `vocabulary` Set came back as {}, and with the Mac
     * away after a restart scripts.mentions() threw "vocabulary.has is not a function" (found 2026-12-18). What was on
     * is kept with how long before it went it was read, as a Mac sends it.
     */
    remember(gone) {
      if (!gone || typeof gone !== 'object' || lastGone) return;
      const since = Number(gone.since) || 0;
      const kept = gone.scripts && typeof gone.scripts === 'object' ? gone.scripts : null;
      const blocks = Array.isArray(kept?.blocks) ? kept.blocks : [];
      const raw = kept ? {
        blocks: blocks.map((block) => {
          const state = block?.state && typeof block.state === 'object' ? { ...block.state } : null;
          const at = Number(state?.at);
          if (state) delete state.at;
          return { id: block?.id, manifest: block?.manifest, ...(state && Number.isFinite(at) ? { state: { ...state, ago: Math.max(0, since - at) } } : {}) };
        }),
        scenes: kept.scenes
      } : null;
      let scripts = null;
      try {
        scripts = raw ? snapshotIn(raw, since || now()) : null;
      } catch (err) {
        log('hands: the scripts of the Mac that went couldn’t be read back:', err.message);
      }
      lastGone = { name: String(gone.name || 'your Mac').slice(0, 80), since, abilities: gone.abilities && typeof gone.abilities === 'object' ? gone.abilities : {}, scripts };
    },
    /** Seconds since the user touched any of them, as of now; Infinity with none or nothing said yet. */
    idleSeconds() {
      return Math.min(Infinity, ...[...macs.values()].map(idleOf));
    },

    /**
     * Training mode (voice-training.js), when the voice is heard here and the face is on a computer's camera: what
     * the computers with it on saw while a line was said, told by its time here as how long ago it began and how long
     * it lasted, which their clocks agree on whatever the time on them is. The one that saw the user talking, if any
     * did; else whatever one said; null with none on.
     * @param {{from:number, to:number}} line  on this server's clock
     */
    async face({ from, to }) {
      const watching = [...macs.values()].filter((mac) => mac.state.switches?.training === true);
      if (!watching.length || !(to > from)) return null;
      const said = await Promise.all(watching.map((mac) => quick(mac, 'face', { ago: now() - from, lasted: to - from }, null)));
      const told = said.filter((one) => one && typeof one === 'object' && typeof one.verdict === 'string');
      return told.find((one) => one.verdict === 'speaking') || told[0] || null;
    },
    /** How much training has learned from, for the Settings of the computers with it on. */
    trained(report = {}) {
      for (const mac of macs.values()) {
        if (mac.state.switches?.training !== true) continue;
        void quick(mac, 'trained', { kept: Number(report.kept) || 0, clips: Number(report.clips) || 0 }, null);
      }
    },

    /**
     * The computer something would be asked of, as a work card names it ({id, name}), or null with none connected:
     * the one the words name, else the one on `device`, else the one in use (pick).
     */
    which(text = '', device = '') {
      const mac = pick({ text: String(text ?? ''), device: String(device ?? '') });
      return mac ? { id: mac.id, name: mac.name } : null;
    },

    /**
     * Stop, on the phone's card of a computer's task (main.js stopWork): that computer's assistant's task called off,
     * as the website's switch for it does (`set` {stop}). Only the computer named: another's task is never stopped in
     * its place. With none named, the one in use.
     */
    async stop(device = '') {
      const mac = device ? byId(device) : nearest();
      if (!mac) return { ok: false, why: device ? 'That Mac isn’t connected to me any more.' : NO_MAC };
      try {
        return (await request(mac, 'set', { change: { stop: true } }, QUICK_MS)) ?? { ok: false };
      } catch (err) {
        return { ok: false, why: err.code === 'no_mac' ? NO_MAC : `Your Mac didn’t answer: ${err.message}.` };
      }
    },

    /**
     * The phone's music card (main.js mediaFor): what's playing on a computer (`op` 'now'), or one of the card's
     * buttons pressed there and what's playing after. `exact`: only the computer named (the card's own), never
     * another in its place. Null with none to ask, or one that didn't say (from before 2026-12-07, or too slow).
     * @returns {Promise<{ok:boolean, media:object|null, mac:{id:string, name:string}, why?:string}|null>}
     */
    async media(device = '', { op = 'now', value, app = '', exact = false } = {}) {
      const mac = byId(device) || (exact ? null : nearest());
      if (!mac) return null;
      const doing = op !== 'now';
      const args = doing ? { action: String(op).slice(0, 12), ...(Number.isFinite(Number(value)) && value !== null && value !== '' ? { value: Number(value) } : {}), ...(app === 'spotify' || app === 'music' ? { app } : {}) } : {};
      try {
        const got = await request(mac, doing ? 'media-do' : 'media-now', args, doing ? MEDIA_DO_MS : MEDIA_MS);
        const where = { id: mac.id, name: mac.name };
        if (!doing) return { ok: true, media: got && typeof got === 'object' ? got : null, mac: where };
        const media = got?.media && typeof got.media === 'object' ? got.media : null;
        return got?.ok === false ? { ok: false, media, mac: where, why: String(got.text || '').slice(0, 200) } : { ok: true, media, mac: where };
      } catch (err) {
        if (err.code !== 'no_mac' && !/Not something the Mac does/.test(String(err.message))) log('hands: music not answered:', err.message);
        return null;
      }
    },

    /**
     * His checkup (doctor.js), asked of every computer linked: each one's own part (permissions, its input helper, its
     * mic, Chrome, its voice), or why it didn't say. A Mac from before 2026-12-17 doesn't know the op.
     * @returns {Promise<{id:string, name:string, findings?:object[], error?:string}[]>}
     */
    async checkup({ ping = false, device = '' } = {}) {
      const asked = device ? [byId(device)].filter(Boolean) : [...macs.values()];
      return Promise.all(asked.map(async (mac) => {
        try {
          const found = await request(mac, 'checkup', { ping: ping === true }, CHECKUP_MS);
          return { id: mac.id, name: mac.name, findings: Array.isArray(found) ? found.slice(0, 40) : [] };
        } catch (err) {
          return { id: mac.id, name: mac.name, error: String(err?.message || err).slice(0, 200) };
        }
      }));
    },

    /** A chat's own commands and assistant. */
    for: hands,
    /** The first chat's (and the only one's, where there's one). */
    commands: local.commands,
    assistant: local.assistant,
    /** The user's scripts on the computer being used: for what's run at a time, which is no chat's. (`scripts` is Controls'.) */
    userScripts: scriptsFor(),

    /**
     * A switch of a computer's Jester, thrown from his website (the phone as a remote): asleep, gestures, the cursor,
     * Jester himself; or its task stopped.
     * @param {string} device  which computer, or '' for the one being used
     */
    async set(device, change) {
      try {
        return (await request(byId(device) || nearest(), 'set', { change }, QUICK_MS)) ?? { ok: false };
      } catch (err) {
        return { ok: false, why: err.code === 'no_mac' ? NO_MAC : `Your Mac didn’t answer: ${err.message}.` };
      }
    },

    /**
     * Where a computer is, from Location Services (mac-location.js): the user's using it, or his website in its window
     * (device-location.js). As whereabouts.js takes a position: { ok, lat, lon, accuracy } or { ok: false, code }.
     */
    async where(timeoutMs = 25000, device = '') {
      try {
        const got = await request(byId(device) || nearest(), 'where', { timeoutMs }, timeoutMs + QUICK_MS);
        return got && typeof got === 'object' ? got : { ok: false, code: 2 };
      } catch (err) {
        return { ok: false, code: err.code === 'timeout' ? 3 : 2, message: err.code === 'no_mac' ? '' : err.message };
      }
    },

    /**
     * Boxes for his phones (phone-hands.js): each computer whose scripts share files with a phone asked to seal them
     * for these phones; each box marked with the Mac that sealed and signed it, for the phone to check against the key
     * it pinned for that Mac. `unpaired`: the phones each Mac said aren't paired with it, with that Mac, for the phone
     * to be asked. `macs`: each Mac that answered, by id and name (a phone that hasn't pinned one that seals for it is
     * asked to pair with it, phone-hands.js toPair). A Mac from before 2026-12-18 doesn't know the op: it has no boxes,
     * and that's all; one from before pairing answers with its boxes alone, unsigned, which no phone keeps.
     * @param {{id:string, seal:string}[]} asked
     * @returns {Promise<{boxes:{phone:string, block:string, kind:string, version:string, box:string, mac:string, sig?:string}[], unpaired:{phone:string, mac:{id:string, name:string}}[], macs:{id:string, name:string}[]}>}
     */
    async sealFor(asked) {
      const phones = (Array.isArray(asked) ? asked : []).map(({ id, seal }) => ({ id: String(id), seal: String(seal) }));
      const out = { boxes: [], unpaired: [], macs: [] };
      if (!phones.length) return out;
      const answers = await Promise.all([...macs.values()].filter(sharesWithPhones).map(async (mac) => {
        try {
          return { mac, got: await request(mac, 'seal-for', { phones }, SEAL_MS) };
        } catch (err) {
          if (!/Not something the Mac does/.test(String(err.message))) log('hands: seal-for not answered:', err.message);
          return { mac, got: null };
        }
      }));
      for (const { mac, got } of answers) {
        if (got) out.macs.push({ id: mac.id, name: mac.name });
        const answer = Array.isArray(got) ? { boxes: got } : got && typeof got === 'object' ? got : {};
        for (const box of Array.isArray(answer.boxes) ? answer.boxes : []) if (box && typeof box === 'object') out.boxes.push({ ...box, mac: mac.id });
        for (const phone of Array.isArray(answer.unpaired) ? answer.unpaired : []) if (typeof phone === 'string') out.unpaired.push({ phone: phone.slice(0, 64), mac: { id: mac.id, name: mac.name } });
        // A phone whose key isn't the one it paired with (the app put back, its Keychain cleared) is asked to pair
        // again too: nothing's sealed for it till then, and the codes on the two screens are what settle it.
        const changed = (Array.isArray(answer.changed) ? answer.changed : []).filter((phone) => typeof phone === 'string');
        for (const phone of changed) out.unpaired.push({ phone: phone.slice(0, 64), mac: { id: mac.id, name: mac.name }, changed: true });
        if (changed.length) log(`phone hands: ${mac.name} was given a key for ${changed.length} phone${changed.length === 1 ? '' : 's'} that it didn’t pair with`);
      }
      return out;
    },

    /**
     * A pairing step relayed to the Mac named (phone-hands.js pairFrom): its answer, as it gave it. Rejects with code
     * 'no_mac' when that Mac isn't connected.
     */
    pair(macId, args) {
      return request(byId(String(macId ?? '')), 'pair', JSON.parse(JSON.stringify(args ?? {})), PAIR_MS);
    },

    /**
     * Controls, asked on his website: the computer's answer, as main.js's scriptsAsked would give it there, or why not.
     * @param {object} message  the page's { op, … }, as it sent it
     * @param {string} [device]  the computer the page is on, when it's one of them
     */
    async scripts(message, device = '') {
      const op = String(message?.op ?? '');
      let asked;
      try {
        asked = JSON.parse(JSON.stringify(message ?? {}));
      } catch {
        return { ok: false, why: 'That couldn’t be sent to your Mac.' };
      }
      try {
        const result = await request(byId(device) || nearest(), 'scripts', { message: asked }, SCRIPTS_MS[op] || SCRIPTS_QUICK_MS);
        return result && typeof result === 'object' ? result : { ok: false, why: 'Your Mac didn’t say.' };
      } catch (err) {
        return { ok: false, why: err.code === 'no_mac' ? NO_MAC_SCRIPTS : `Your Mac didn’t answer: ${err.message}.` };
      }
    }
  };
}
